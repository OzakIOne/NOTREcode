import {
  decodeUiInput,
  type UiCaller,
  type UiCommand,
  type UiCommandRecord,
  type UiController,
  UiCommandRefused,
  type UiRefusalCode,
  type UiRunResult,
  type UiSnapshot,
  uiSnapshotFindings,
} from '@maocode/ui-control'
import { Deferred, Effect, Schema } from 'effect'
import * as Semaphore from 'effect/Semaphore'
import type { ShellMessage, ShellMessages, ShellModel } from '../shell/shell-model.ts'
import type { ShellAction } from '../shell-actions.ts'
import { webPlaceOf, webUiSnapshot } from './snapshot.ts'

/**
 * The page as a controller (golden rule 12): `commands()`, `snapshot()`, `run()`, `settled()` and `records()` over the
 * running shell. The palette, a key, a click, a `page.*` WebMCP call and a test all call `run` with a command id, so the
 * four of them take one path -- decoded input, authority, precondition, the Messages the click sends, one revision -- and
 * a driver that is refused learns the same thing a person would.
 *
 * The frame is read from the shell after every call rather than kept here: the update is the page's own, and a snapshot
 * the controller invented would disagree with what is on screen.
 */

export interface WebUiControllerOptions {
  /** The shell as it stands. Read after every call, never before: the frame is what the update reached. */
  readonly model: () => ShellModel
  /** The URL the page shows, as `window.location` spells it. */
  readonly url: () => string
  /** The commands the page declares (`WebCommands.of`), once the actions' chunk has loaded. */
  readonly commands: () => ReadonlyArray<UiCommand>
  /** The action behind a command id, so `run` sends the Messages a click sends. */
  readonly action: (name: string) => ShellAction | undefined
  /** The shell's Messages, the way a view builds them. */
  readonly messages: ShellMessages
  /** Hands Messages to the shell's update and resolves once it ran: what a click does. */
  readonly dispatch: (messages: ReadonlyArray<ShellMessage>) => Effect.Effect<void>
}

/** A defect a driver cannot recover from: a command whose action is missing, a frame the contract refuses. */
class WebUiControllerDefect extends Error {
  override readonly name = 'WebUiControllerDefect'
}

/** The command id of an action name: `page.<name>`. */
const commandPrefix = 'page.'

export const makeWebUiController = (options: WebUiControllerOptions): Effect.Effect<UiController> =>
  Effect.gen(function* () {
    // Read on the first call, never at construction: the actions' chunk may still be loading when the page is built, and
    // the catalogue a page declares does not change under it.
    let declared: ReadonlyArray<UiCommand> | undefined
    let byId: ReadonlyMap<string, UiCommand> | undefined
    const all = () => (declared ??= options.commands())
    const index = () => {
      if (byId !== undefined) return byId
      const commands = all()
      const found = new Map(commands.map(command => [command.id, command]))
      if (found.size !== commands.length)
        throw new WebUiControllerDefect('two commands share one id, and a controller looks a command up by id alone. Give every action its own name.')
      byId = found
      return found
    }
    // The frame is the shell's current Model under this page's revision: never a snapshot kept from an older call, which
    // would decide a precondition on a page that has moved since.
    let revision = 0
    const published = (): UiSnapshot => webUiSnapshot(options.model(), webPlaceOf(options.url()), revision)
    const log: Array<UiCommandRecord> = []
    // Calls in flight, from the moment `run` starts until the shell has drawn what it asked for.
    let pending = 0
    let idle = yield* Deferred.make<void>()
    yield* Deferred.succeed(idle, undefined)

    const begin = Effect.gen(function* () {
      pending += 1
      if (pending === 1) idle = yield* Deferred.make<void>()
    })
    const end = Effect.gen(function* () {
      pending -= 1
      if (pending === 0) yield* Deferred.succeed(idle, undefined)
    })

    const refuse = (id: string, caller: UiCaller, input: Schema.Json, code: UiRefusalCode, message: string, hint: string) =>
      Effect.gen(function* () {
        log.push({ seq: log.length, id, caller, input, outcome: 'refused', refused: code, revisionBefore: revision, revisionAfter: revision })
        return yield* new UiCommandRefused({ code, command: id, caller, message, hint })
      })

    const body = (id: string, input: Schema.Json, caller: UiCaller): Effect.Effect<UiRunResult, UiCommandRefused> =>
      Effect.gen(function* () {
        const revisionBefore = published().revision
        const command = index().get(id)
        if (command === undefined)
          return yield* refuse(
            id,
            caller,
            input,
            'unknown-command',
            `\`${id}\` is not a command on this web surface.`,
            `Use one of: ${[...index().keys()].join(', ')}.`,
          )
        const decoded = yield* decodeUiInput(command, input, caller).pipe(
          Effect.catchTag('UiCommandRefused', refusal => refuse(id, caller, input, refusal.code, refusal.message, refusal.hint)),
        )
        if (!command.permits(caller))
          return yield* refuse(
            id,
            caller,
            input,
            'authority',
            `\`${id}\` is a human command, and its caller is an agent.`,
            `Ask the user to run \`${command.label}\` on the page, or use a command whose authority is \`any\`.`,
          )
        if (!command.allows(published()))
          return yield* refuse(
            id,
            caller,
            input,
            'precondition',
            `\`${id}\` does not apply to this frame (revision ${revisionBefore}).`,
            `Bring the page to the state \`${id}\` declares first: \`commands()\` reports what the current frame permits.`,
          )
        const action = options.action(id.startsWith(commandPrefix) ? id.slice(commandPrefix.length) : id)
        if (action === undefined)
          return yield* refuse(
            id,
            caller,
            input,
            'unknown-command',
            `\`${id}\` has no action on this page: its chunk has not loaded, or the view left.`,
            'Reopen the palette to list the actions this page offers now.',
          )
        const messages = action.run({
          m: options.messages,
          model: options.model(),
          input: decoded,
          // The channel the call came from travels with the kernel call it makes: a trace says whether a person clicked.
          correlationId: caller._tag === 'agent' ? `webmcp:${id}:${log.length + 1}` : '',
        })
        // The action's own refusal is a precondition: the page is not in a state it can act in, and it just said why.
        if (typeof messages === 'string')
          return yield* refuse(
            id,
            caller,
            input,
            'precondition',
            messages,
            `\`commands()\` reports what revision ${revisionBefore} permits; the page names the first step in its message.`,
          )
        yield* options.dispatch(messages)
        const next = webUiSnapshot(options.model(), webPlaceOf(options.url()), revisionBefore + 1)
        const findings = uiSnapshotFindings(next)
        if (findings.length > 0)
          return yield* Effect.die(
            new WebUiControllerDefect(
              `\`${id}\` published an invalid frame: ${findings.join('; ')}. Check the frame with \`uiSnapshotFindings\` before publishing it.`,
            ),
          )
        const record: UiCommandRecord = { seq: log.length, id, caller, input: decoded, outcome: 'applied', revisionBefore, revisionAfter: next.revision }
        log.push(record)
        revision = next.revision
        return { record, snapshot: next }
      })

    return {
      commands: () => all(),
      snapshot: () => Effect.sync(published),
      run: (id, input, caller) => Effect.andThen(begin, body(id, input, caller)).pipe(Effect.ensuring(end)),
      settled: () => Deferred.await(idle),
      records: () => Effect.sync(() => log),
    }
  })

/**
 * What one call acts on: the frame the calling channel shows, and where its Messages go. The palette's binding applies
 * them inside the shell's update; WebMCP's offers them to the shell and waits for the render.
 */
export interface WebUiBinding {
  readonly model: () => ShellModel
  readonly url: () => string
  readonly dispatch: (messages: ReadonlyArray<ShellMessage>) => Effect.Effect<void>
}

/**
 * The page's one controller (web-6): one log and one revision, whichever channel ran the command, so a palette row, a
 * key, a click and a `page.*` call show up in one sequence a driver, a replay or a test can read. Each call names the
 * binding it acts through, because the channels dispatch differently; the calls are serialized, so two of them never
 * share a frame mid-call.
 */
export interface WebUiPage {
  /** Every command this page offers (`WebCommands.of`), for the palette and for `page.tools`. */
  readonly commands: () => ReadonlyArray<UiCommand>
  /** The command log so far: the palette's rows and WebMCP's calls, in the order they ran. */
  readonly records: () => Effect.Effect<ReadonlyArray<UiCommandRecord>>
  /** The frame as it stands, read without running anything: what `page.state` answers with. */
  readonly frame: (binding: WebUiBinding) => UiSnapshot
  /** One command, run the way a click runs it: its id, its raw input, who ran it, and the binding of the channel. */
  readonly run: (call: {
    readonly binding: WebUiBinding
    readonly id: string
    readonly input: Schema.Json
    readonly caller: UiCaller
  }) => Effect.Effect<UiRunResult, UiCommandRefused>
  /** Resolves once no call is in flight. */
  readonly settled: () => Effect.Effect<void>
}

/**
 * The page's controller, built once: the palette, the keys and WebMCP then share one log and one revision. Built by
 * whoever owns the page's lifetime (the shell's update for the palette, the pairing stream for WebMCP), so a rebuilt page
 * never keeps records of a page that is gone.
 */
export const makeWebUiPage = (options: Omit<WebUiControllerOptions, 'model' | 'url' | 'dispatch'>): Effect.Effect<WebUiPage> =>
  Effect.gen(function* () {
    const gate = yield* Semaphore.make(1)
    // The binding of the call in flight: only `run` sets it, under the gate, so the controller's own closures read the
    // channel that is running and nothing else.
    let bound: WebUiBinding | undefined
    const bindingOf = (): WebUiBinding => {
      if (bound === undefined)
        throw new WebUiControllerDefect('a page command ran outside its channel: call `run` with the binding of the palette or of the pairing.')
      return bound
    }
    let revision = 0
    const controller = yield* makeWebUiController({
      commands: options.commands,
      action: options.action,
      messages: options.messages,
      model: () => bindingOf().model(),
      url: () => bindingOf().url(),
      dispatch: messages => bindingOf().dispatch(messages),
    })
    return {
      commands: () => controller.commands(),
      records: () => controller.records(),
      settled: () => controller.settled(),
      frame: binding => webUiSnapshot(binding.model(), webPlaceOf(binding.url()), revision),
      run: call =>
        gate.withPermits(1)(
          Effect.suspend(() => {
            bound = call.binding
            return controller.run(call.id, call.input, call.caller)
          }).pipe(
            Effect.tap(result => Effect.sync(() => (revision = result.record.revisionAfter))),
            Effect.ensuring(Effect.sync(() => (bound = undefined))),
          ),
        ),
    }
  })
