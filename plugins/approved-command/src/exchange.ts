import { keepTail, pipedProgram, type Line } from './child.ts'
import { ApprovedCommandFailure, type RestartResult, type WaitingRequest } from './contracts.ts'
import { helperReplyOf, refuseLine, requestLine, signedRequestOf, windowAnswerOf } from './protocol.ts'
import { pathsOf, remoteHelper, type ApprovedCommandPrograms } from './programs.ts'
import { sshArgs } from './ssh.ts'
import type { WaitingTable } from './waiting.ts'
import { ChildProcessSpawner } from 'effect/process'
import { Clock, Deferred, Effect, FileSystem, Option, Ref, Scope } from 'effect'

/**
 * One request, from its first line to the helper's `exit`: the helper on the machine signs the request it made up, the
 * person answers it on the Mac with a fingerprint, and this plugin carries every line through unchanged. It never
 * decides and never signs. A request it cannot follow to the end says how far it got instead of guessing.
 */

/** What is kept of the command's output: the last 64 KiB, and the answer says when some was dropped. */
const outputLimit = 64 * 1024

export interface ExchangeInput {
  readonly programs: ApprovedCommandPrograms
  readonly machine: string
  readonly target: string
  readonly service: string
  readonly reason: string
  readonly askedBy: { readonly id: string; readonly kind: string }
  readonly waiting: WaitingTable
}

const failure = (message: string, hint: string) => new ApprovedCommandFailure({ message, hint })

const clipped = (text: string) => (text.length <= 200 ? text : `${text.slice(0, 200)}…`)

const socketHint = (machine: string) =>
  `systemctl status notrecode-approved-command.socket on ${machine}, and check that its helper is installed (\`notre approved-command prepare …\` sets one up).`

const tooLong = (what: string, machine: string, hint: string) =>
  failure(`${what} on ${machine} wrote a line longer than 64 KiB, so this plugin stopped reading it`, hint)

/** The last three lines a program wrote on stderr, cut to 300 characters: what a person needs to see why it ended. */
const lastWords = (text: string) => {
  const trimmed = text.trim()
  if (trimmed === '') return ''
  return trimmed.split('\n').slice(-3).join(' | ').slice(-300)
}

/** Nothing ran, and the helper itself is the one that said so. */
const dropped = (input: ExchangeInput, message: string): RestartResult => ({
  outcome: 'refused',
  exitCode: null,
  output: '',
  code: 'dropped',
  message: `${message} Nothing ran.`,
})

export const restartExchange: (
  input: ExchangeInput,
) => Effect.Effect<RestartResult, ApprovedCommandFailure, Scope.Scope | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem> = Effect.fn(
  'approved-command restart exchange',
)(function* (input) {
  const paths = pathsOf(input.programs)
  const fs = yield* FileSystem.FileSystem
  if (input.programs.platform !== 'darwin')
    return yield* failure(
      `Requests are approved on the Mac, and this server is not one (${input.programs.platform})`,
      `Run the same command from the installation on the Mac that holds the approver key: only a fingerprint there can approve.`,
    )
  if (!(yield* fs.exists(paths.window).pipe(Effect.orElseSucceed(() => false))))
    return yield* failure(
      `The approval window is not built yet (${paths.window})`,
      `Run \`notre approved-command prepare …\` for a machine on this Mac: it builds the window from mac/build.sh and makes the approver key when there is none.`,
    )
  const helper = yield* pipedProgram({
    program: input.programs.ssh,
    args: sshArgs({
      machine: input.machine,
      target: input.target,
      connectSeconds: input.programs.connectSeconds,
      script: `exec ${remoteHelper} connect`,
    }),
    what: `ssh ${input.machine}`,
    hint: `Check that \`${input.programs.ssh} ${input.target}\` logs in without a prompt, then ${socketHint(input.machine)}`,
  })

  yield* helper.write(requestLine({ service: input.service, reason: input.reason }))

  // The helper's first answer: a refusal, or the request it made up for a person to look at.
  const first = yield* helper.read
  if (first._tag === 'TooLong')
    return yield* tooLong('The helper', input.machine, `Check the helper's version on ${input.machine}; this plugin speaks the protocol of ${remoteHelper}.`)
  if (first._tag === 'End') {
    const words = lastWords(yield* helper.stderr)
    return dropped(input, `The connection to ${input.machine} closed before the helper signed a request${words === '' ? '' : `: ${words}`}.`)
  }
  const opened = helperReplyOf(first.text)
  if (Option.isNone(opened))
    return yield* failure(
      `The helper on ${input.machine} answered with a message this plugin does not understand: ${clipped(first.text)}`,
      `Check the helper's version on ${input.machine}; this plugin speaks the protocol of ${remoteHelper}.`,
    )
  if (opened.value.op === 'refused')
    return {
      outcome: 'refused',
      exitCode: null,
      output: '',
      code: opened.value.code,
      message: `The helper on ${input.machine} refused: ${opened.value.message}`,
    }
  if (opened.value.op !== 'pending')
    return yield* failure(
      `The helper on ${input.machine} sent \`${opened.value.op}\` before it made up a request`,
      `Nothing ran. Check the helper's version on ${input.machine} and ask again.`,
    )

  const signed = signedRequestOf(opened.value.request)
  if (Option.isNone(signed))
    return yield* failure(
      `The helper on ${input.machine} sent a request this plugin cannot read`,
      `Nothing ran. Check the helper's version on ${input.machine}; this plugin only passes the bytes it signed to the window.`,
    )
  const request = signed.value
  if (request.machine !== input.machine)
    return yield* failure(
      `The helper on ${input.machine} signs its requests as ${request.machine}, so the window would name another machine`,
      `Set that machine up again (\`notre approved-command prepare --machine ${request.machine} …\`) or install its helper with the installer's --machine ${input.machine}.`,
    )

  // The one request this plugin carries for that machine, published while it waits for the fingerprint.
  const answer = yield* Deferred.make<string>()
  const now = yield* Clock.currentTimeMillis
  const entry: WaitingRequest = {
    id: `${input.machine}-${request.number.slice(0, 16)}`,
    machine: input.machine,
    arguments: request.arguments,
    reason: { text: input.reason, writtenBy: 'agent' },
    askedBy: input.askedBy,
    expiresAt: now + request.seconds * 1_000,
  }
  yield* input.waiting.publish({ request: entry, answer })

  const windowProblem = yield* Ref.make<ApprovedCommandFailure | undefined>(undefined)
  /**
   * The person's answer, or a refusal from elsewhere. The window lives in a scope of its own, closed as soon as the
   * answer is known: a panel nobody can answer any more goes away with it.
   */
  const windowOutcome = yield* Effect.scoped(
    Effect.gen(function* () {
      const window = yield* pipedProgram({
        program: paths.window,
        args: ['approve'],
        what: 'The approval window',
        hint: `Build it again with \`notre approved-command prepare …\` here, which runs mac/build.sh when the window is missing or its sources changed.`,
      })
      // The pending line, exactly as the helper wrote it: the window checks the helper's signature over its bytes.
      yield* window.write(first.text)

      yield* Effect.gen(function* () {
        const said = yield* window.read
        if (said._tag === 'TooLong') {
          yield* Ref.set(windowProblem, tooLong('The approval window', 'this Mac', 'Build the window again with `notre approved-command prepare …`.'))
          return
        }
        if (said._tag === 'End') {
          yield* Ref.set(
            windowProblem,
            failure(
              'The approval window closed without an answer, so nothing was signed',
              'Nothing ran. Ask again, or check what is missing with `notre approved-command status`.',
            ),
          )
          return
        }
        const parsed = windowAnswerOf(said.text)
        if (Option.isNone(parsed)) {
          yield* Ref.set(
            windowProblem,
            failure(
              `The approval window answered with a message this plugin does not understand: ${clipped(said.text)}`,
              'Nothing ran. Build the window again with `notre approved-command prepare …`, then ask again.',
            ),
          )
          return
        }
        // The answer goes to the helper as the window wrote it: `refuse`, or `approve` with the signature.
        yield* Deferred.succeed(answer, parsed.value.op === 'refuse' ? refuseLine : said.text)
      }).pipe(Effect.ensuring(Effect.flatMap(Deferred.isDone(answer), done => (done ? Effect.void : Deferred.succeed(answer, refuseLine)))), Effect.forkScoped)

      return yield* Deferred.await(answer).pipe(
        Effect.map(line => ({ _tag: 'answered' as const, line })),
        Effect.race(helper.ended.pipe(Effect.as({ _tag: 'ended' as const }))),
      )
    }),
  ).pipe(Effect.ensuring(input.waiting.forget(entry.id)))

  if (windowOutcome._tag === 'ended') {
    for (;;) {
      const left: Line = yield* helper.read
      if (left._tag === 'End') return dropped(input, `The connection to ${input.machine} closed while the approval window was open, so the window was closed.`)
      if (left._tag === 'TooLong')
        return yield* failure(
          `The helper on ${input.machine} wrote a line longer than 64 KiB`,
          `The connection to ${input.machine} closed while the approval window was open; check the helper's version there and ask again.`,
        )
      const leftReply = helperReplyOf(left.text)
      if (Option.isSome(leftReply) && leftReply.value.op === 'refused')
        return {
          outcome: 'refused',
          exitCode: null,
          output: '',
          code: leftReply.value.code,
          message: `The helper on ${input.machine} refused: ${leftReply.value.message}`,
        }
    }
  }
  const line = windowOutcome.line
  const problem = yield* Ref.get(windowProblem)
  if (problem !== undefined) {
    yield* helper.write(line)

    return yield* problem
  }

  yield* helper.write(line)

  let output = ''
  let droppedSome = false
  let started = false
  let code: string | null = null
  let message = ''
  /** A signature may have gone to the helper: from here on, nothing this plugin sees can rule the restart out. */
  const sent = line !== refuseLine
  const mayHaveRun = sent ? `The restart may have run: look at ${input.service} on ${input.machine} first. ` : 'Nothing ran. '

  for (;;) {
    const next: Line = yield* helper.read
    if (next._tag === 'TooLong')
      return yield* failure(`The helper on ${input.machine} wrote a line longer than 64 KiB`, `${mayHaveRun}Check the helper's version there.`)
    if (next._tag === 'End') {
      if (line === refuseLine) return dropped(input, `The connection to ${input.machine} closed after the refusal.`)
      return {
        outcome: 'unknown',
        exitCode: null,
        output: droppedSome ? `${output}\n[earlier output dropped]` : output,
        code,
        message: `The connection to ${input.machine} closed after the fingerprint was given, so the restart may have run. Look at ${input.service} on ${input.machine} (systemctl status ${input.service}) before asking again.`,
      }
    }
    const reply = helperReplyOf(next.text)
    if (Option.isNone(reply))
      return yield* failure(
        `The helper on ${input.machine} answered with a message this plugin does not understand: ${clipped(next.text)}`,
        `${mayHaveRun}Check the helper's version there.`,
      )
    const value = reply.value
    const keptOutput = () => {
      const kept = keepTail(output, outputLimit)
      return kept.dropped || droppedSome ? `${kept.text}\n[earlier output dropped]` : kept.text
    }
    if (value.op === 'refused') {
      if (started)
        return {
          outcome: 'unknown',
          exitCode: null,
          output: keptOutput(),
          code: null,
          message: `The helper on ${input.machine} refused after it had started the command (${value.code}: ${value.message}), so the restart may have run. Look at ${input.service} on ${input.machine} (systemctl status ${input.service}) before asking again.`,
        }
      code = value.code
      message = value.message
      break
    }
    if (value.op === 'started') {
      if (started)
        return yield* failure(
          `The helper on ${input.machine} started the command twice`,
          `Look at ${input.service} on ${input.machine} (systemctl status ${input.service}) before asking again.`,
        )
      started = true
      continue
    }
    if (value.op === 'output') {
      if (!started)
        return yield* failure(
          `The helper on ${input.machine} sent output before it started the command`,
          `${mayHaveRun}Check the helper's version on ${input.machine} and ask again.`,
        )
      const kept = keepTail(`${output}${value.text}`, outputLimit)
      output = kept.text
      droppedSome = droppedSome || kept.dropped
      continue
    }
    if (value.op !== 'exit')
      return yield* failure(
        `The helper on ${input.machine} sent \`${value.op}\` where the end of the command belongs`,
        `${mayHaveRun}Check the helper's version there, then ask again.`,
      )
    if (!started)
      return {
        outcome: 'unknown',
        exitCode: null,
        output: keptOutput(),
        code: null,
        message: `The helper on ${input.machine} said the command ended with code ${value.code} without saying it started, so the restart may have run. Look at ${input.service} on ${input.machine} (systemctl status ${input.service}) before asking again.`,
      }
    return {
      outcome: 'ran',
      exitCode: value.code,
      output: keptOutput(),
      code: null,
      message:
        value.code === 0
          ? `${input.service} restarted on ${input.machine}.`
          : `The command ended with code ${value.code} on ${input.machine}: the service may not have restarted.`,
    }
  }

  const kept = keepTail(output, outputLimit)
  return {
    outcome: 'refused',
    exitCode: null,
    output: kept.dropped || droppedSome ? `${kept.text}\n[earlier output dropped]` : kept.text,
    code,
    message: `Nothing ran on ${input.machine}: ${message}`,
  }
})
