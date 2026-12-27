import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'
import { Effect, Fiber, FileSystem, Path, Queue, Schema, Stream } from 'effect'
import { browseVersion } from '../src/version.ts'
import { type ChromeSession, BrowserUse } from '../src/contracts.ts'
import { browserUsePlugin } from '../src/plugin.ts'

export const site = 'https://shop.example'

/** The owner on the NOTREcode page, and the agent of thread `t1`. */
export const owner: Invocation = human('owner', { channel: 'web' })
export const agentOf = (thread: string): Invocation => agent('agent:default', { scope: { thread }, onBehalfOf: owner.participant })

const Page = Schema.Struct({
  version: Schema.String,
  relay: Schema.String,
  extension: Schema.NullOr(Schema.String),
  connected: Schema.Boolean,
  tab: Schema.NullOr(Schema.String),
  url: Schema.String,
  title: Schema.String,
  outline: Schema.Array(Schema.String),
  /** Whether the page shows a password, code or card field, and what Browse says when it cannot tell. */
  privateField: Schema.Boolean,
  waitFails: Schema.optionalKey(Schema.String),
  /** Why the tab is gone, in Browse's words, for the next call; or for the one of `tool` that runs. */
  gone: Schema.NullOr(Schema.String),
  during: Schema.NullOr(Schema.Struct({ tool: Schema.String, says: Schema.String })),
  handoff: Schema.String,
})
type Page = typeof Page.Type
const PageFile = Schema.fromJsonString(Page)
const Call = Schema.fromJsonString(Schema.Struct({ name: Schema.String, input: Schema.Record(Schema.String, Schema.Json) }))

const firstPage: Page = {
  version: browseVersion,
  relay: browseVersion,
  extension: browseVersion,
  connected: true,
  tab: null,
  url: 'about:blank',
  title: 'Shop',
  outline: [
    '- link "Orders" [ref=e1]',
    '- button "Pay now" [ref=e2]',
    '- textbox "Name" [ref=e3]',
    '- textbox "Card number" [ref=e4]',
    '- combobox "Size" [ref=e5 selected="S" 3 options]',
  ],
  privateField: false,
  gone: null,
  during: null,
  handoff: 'continued',
}

/** A `browse` command of this test alone: the page it answers from, what the person in Chrome does to it, and what it ran. */
export const standIn = Effect.fn('test browse')(function* (page: Partial<Page> = {}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-browser-use-' })
  const script = yield* path.fromFileUrl(new URL('fixtures/fake-browse.mjs', import.meta.url))
  const command = path.join(folder, 'browse')
  const state = path.join(folder, 'state.json')
  yield* fs.writeFileString(command, `#!/bin/sh\nexec node '${script}' '${folder}' "$@"\n`)
  yield* fs.chmod(command, 0o755)
  const write = (next: Page) => Effect.flatMap(Schema.encodeEffect(PageFile)(next), text => fs.writeFileString(state, text))
  yield* write({ ...firstPage, ...page })

  return {
    command,
    /** Changes the page, or what the person did in Chrome. */
    now: (change: Partial<Page>) =>
      Effect.gen(function* () {
        const before = yield* Schema.decodeUnknownEffect(PageFile)(yield* fs.readFileString(state))
        yield* write({ ...before, ...change })
      }),
    /** The tools Browse ran, in order. */
    ran: Effect.gen(function* () {
      const file = path.join(folder, 'calls.jsonl')
      if (!(yield* fs.exists(file))) return []
      const lines = (yield* fs.readFileString(file)).trim().split('\n')
      return yield* Effect.forEach(lines, line => Schema.decodeUnknownEffect(Call)(line))
    }),
  }
})

/** The owner's side of what the agent of a thread asks, on a kernel that runs the plugin. */
export const sidesOf = Effect.fn('test sides')(function* (kernel: KernelShape, threadId = 't1') {
  const changes = yield* Queue.unbounded<void>()
  yield* kernel.stream(BrowserUse.watch, {}).pipe(
    Stream.provideService(CurrentInvocation, owner),
    Stream.runForEach(() => Queue.offer(changes, undefined)),
    Effect.forkScoped({ startImmediately: true }),
  )
  const session = kernel.invoke(BrowserUse.session, { threadId }).pipe(
    withInvocation(owner),
    Effect.map(answer => answer.session),
  )
  /** The question on the card, waited for on the plugin's own signal. */
  const question: Effect.Effect<Extract<ChromeSession, { readonly _tag: 'Asking' }>, Effect.Error<typeof session>> = Effect.flatMap(session, now =>
    now._tag === 'Asking'
      ? Effect.succeed(now)
      : Effect.andThen(
          Queue.take(changes),
          Effect.suspend(() => question),
        ),
  )
  const answer = (said: 'yes' | 'no') =>
    Effect.flatMap(question, ({ id }) => kernel.invoke(BrowserUse.answer, { threadId, id, answer: said }).pipe(withInvocation(owner)))
  /** Runs an agent's action that asks, with the owner's answer to it. */
  const asked = <A, E>(act: Effect.Effect<A, E>, said: 'yes' | 'no') =>
    Effect.gen(function* () {
      const running = yield* Effect.forkChild(Effect.result(act), { startImmediately: true })
      yield* answer(said)
      return yield* Fiber.join(running)
    })

  return { kernel, session, question, answer, asked }
})

/** That command, the plugin that runs it, and the owner's side of what an agent asks. */
export const chrome = Effect.fn('test chrome')(function* (
  options: {
    readonly sites?: ReadonlyArray<string>
    readonly page?: Partial<Page>
    /** A command another plugin already ran: what NOTREcode finds after a restart. */
    readonly browse?: Effect.Success<ReturnType<typeof standIn>>
  } = {},
) {
  const { command, now, ran } = options.browse ?? (yield* standIn(options.page))
  const kernel = yield* makeKernel([personOnlyPlugin, browserUsePlugin({ sites: options.sites ?? [site], command })])

  return { ...(yield* sidesOf(kernel)), now, ran }
})
