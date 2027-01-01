import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsGet, runsList } from '@notrecode/runs'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { type Message, messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Fiber, FileSystem, Option, Path, Ref, Schedule, Schema, type Scope } from 'effect'
import {
  agentExternalAccount,
  agentExternalAccountFailed,
  agentExternalPlanCheck,
  agentExternalSessionCarry,
  agentExternalRateLimits,
  ExternalAccountUnavailable,
  type ExternalRateLimitWindow,
} from '@notrecode/agent-runtime-contracts/accounts'
import { sessionMarkerKind } from '@notrecode/agent-runtime-contracts/ids'
import { KeeperClient } from '../src/keeper/client.ts'
import { firstBootInSetup, scratch, session } from './harness.ts'
import { reapedAtEnd, sessionsOf } from './warm-sessions.ts'

/** Two to three fake CLI starts per test, plus the real SQLite boot. */
const timeout = 12_000

firstBootInSetup()

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

interface Refused {
  readonly account: string
  readonly reason: string
}

interface Reported {
  readonly account: string
  readonly windows: ReadonlyArray<ExternalRateLimitWindow>
}

const rateLimitsRecorder = (reported: Ref.Ref<ReadonlyArray<Reported>>) =>
  contribute(agentExternalRateLimits).impl({
    name: 'reported',
    run: request =>
      Effect.as(
        Ref.update(reported, entries => [...entries, { account: request.account, windows: request.windows }]),
        {},
      ),
  })

interface Carried {
  readonly sessionId: string
  readonly from: string | null
  readonly to: string | null
}

const sessionCarrier = (carried: Ref.Ref<ReadonlyArray<Carried>>, copies: boolean) =>
  contribute(agentExternalSessionCarry).impl({
    name: 'carry',
    run: request =>
      Effect.as(
        Ref.update(carried, entries => [...entries, { sessionId: request.sessionId, from: request.from, to: request.to }]),
        { carried: copies, detail: copies ? 'copied' : 'the disk is full' },
      ),
  })

const planChecker = (plan: { readonly of: (account: string) => Effect.Effect<boolean>; readonly nextCheckMs: number }) =>
  contribute(agentExternalPlanCheck).impl({
    name: 'plan',
    run: request =>
      Effect.map(plan.of(request.account), spent => ({
        stop: spent ? { message: `stopped on account ${request.account} (${request.model}): plan spent until 2026-12-23T20:00:00.000Z`, until: null } : null,
        nextCheckMs: plan.nextCheckMs,
      })),
  })

/** The plan of an account is spent once a turn on it reported that the provider bills it: only a report ends the wait. */
const billedSince = (reported: Ref.Ref<ReadonlyArray<Reported>>) => ({
  of: (account: string) =>
    Effect.map(Ref.get(reported), entries => entries.some(entry => entry.account === account && entry.windows.some(window => window.overage === true))),
  nextCheckMs: 600_000,
})

/** Whether a process still runs: signal 0 only asks. */
const runs = (pid: number) =>
  Effect.sync(() => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  })

/**
 * The two rows a selection writes in the account store — the account's `last_used_at` (`store.touch`) and the thread's
 * `ai_accounts_sticky` row (`store.stick`) — as this stand-in keeps them. A turn that ends by asking the accounts plugin a
 * question that records writes them again; one that ends by reading writes nothing.
 */
interface Stored {
  /** `last_used_at`: one entry per account a selection recorded, in order, so a second selection on one turn shows twice. */
  readonly lastUsedAt: ReadonlyArray<string>
  /** `ai_accounts_sticky`: the account the thread's turns are routed to, one row per kind. */
  readonly sticky: ReadonlyArray<readonly [string, string]>
}

/** The accounts a thread's turns were routed to, with the account a person pinned there (`accounts.thread`). */
const routingOf = defineOperation({
  id: 'accounts.thread',
  kind: 'query',
  description: 'Fixture: the accounts a thread is routed to, and the one a person chose.',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Struct({
    accounts: Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        account: Schema.String,
        pinned: Schema.Boolean,
        setBy: Schema.Literals(['person', 'agent']),
        standIn: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
})

/** The account the next turn would use, from recorded readings only (`accounts.next`): it writes nothing. */
const nextOf = defineOperation({
  id: 'accounts.next',
  kind: 'query',
  description: 'Fixture: the account the next turn would use, and the ones that cannot take one.',
  input: Schema.Struct({ thread: Schema.optionalKey(Schema.String), kind: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({
    next: Schema.NullOr(Schema.Struct({ account: Schema.String })),
    others: Schema.Array(Schema.Struct({ account: Schema.String })),
    spent: Schema.Array(Schema.Struct({ account: Schema.String })),
  }),
})

/** Each account and the kind of account it is, as `accounts.list` answers it: an account has one kind. */
const listedOf = defineOperation({
  id: 'accounts.list',
  kind: 'query',
  description: 'Fixture: every account this stand-in knows, with its kind.',
  input: Schema.Struct({
    kind: Schema.optionalKey(Schema.String),
    host: Schema.optionalKey(Schema.String),
    enabled: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Array(Schema.Struct({ account: Schema.Struct({ id: Schema.String, kind: Schema.String }) })),
})

/**
 * A stand-in for `@notrecode/ai-accounts` behind the seam this package defines: it leases the first account in
 * `preference` that is neither excluded nor refused, as a `CLAUDE_CONFIG_DIR`, and records refusals. A lease records the
 * two rows `store.touch` and `store.stick` write; `accounts.thread` and `accounts.next` answer from the same state and
 * record nothing, as they do in the plugin.
 */
const accountRouter = (input: {
  readonly profiles: string
  readonly preference: Ref.Ref<ReadonlyArray<string>>
  readonly refused: Ref.Ref<ReadonlyArray<Refused>>
  /** Set: also fills the rate-limit seam and records what each turn reported. */
  readonly reported?: Ref.Ref<ReadonlyArray<Reported>>
  /** Set: also fills the session-carry seam, records each carry and answers `carried: true`. */
  readonly carried?: Ref.Ref<ReadonlyArray<Carried>>
  /** False: a carry is recorded and fails. */
  readonly copies?: boolean
  /** Set: leases the account a live session runs on when a turn offers it, after this ran. */
  readonly asked?: Effect.Effect<void>
  /** Set: also fills the plan-check seam: whether the plan of the account a turn runs on is spent, asked every `nextCheckMs`. */
  readonly planSpent?: { readonly of: (account: string) => Effect.Effect<boolean>; readonly nextCheckMs: number }
  /** Set: the account a person chose for the thread (`accounts.useForThread`): it leases ahead of every other rule. */
  readonly pinned?: Ref.Ref<string | null>
  /** Set: keeps the two rows a selection writes, as the account store does. */
  readonly stored?: Ref.Ref<Stored>
  /** Set: the accounts that cannot take a turn now (spent, signed out, disabled): `accounts.next` and a lease skip them. */
  readonly spent?: Ref.Ref<ReadonlyArray<string>>
  /** Set: the kind of each account, as `accounts.list` answers it; an account it does not name runs as `claude`. */
  readonly kinds?: Readonly<Record<string, string>>
}) => {
  /** The kind of account an id is: a thread keeps one routing row per kind, and a choice counts for its own kind alone. */
  const kindOf = (account: string) => input.kinds?.[account] ?? 'claude'
  /** Records one selection the way the store does: `touch` the account's `last_used_at`, then `stick` the thread's row. */
  const selected = (account: string) =>
    input.stored === undefined
      ? Effect.void
      : Ref.update(input.stored, stored => ({
          lastUsedAt: [...stored.lastUsedAt, account],
          // `stick` writes nothing when the thread is already on that account, and a pin is never overwritten.
          sticky: stored.sticky.some(([kind, held]) => kind === kindOf(account) && held === account)
            ? stored.sticky
            : [...stored.sticky.filter(([kind]) => kind !== kindOf(account)), [kindOf(account), account] as const],
        }))
  /** The accounts that cannot take a turn now, as routing skips them. */
  const cannotTake = input.spent === undefined ? Effect.succeed(new Set<string>()) : Effect.map(Ref.get(input.spent), ids => new Set(ids))
  /** The account routing recorded for the thread (`ai_accounts_sticky`), null before any turn. */
  const routedNow =
    input.stored === undefined
      ? Effect.succeed(null)
      : Effect.map(Ref.get(input.stored), stored => stored.sticky.find(([kind]) => kind === 'claude')?.[1] ?? null)
  /** The account a person chose for the thread (`accounts.useForThread`), null while nobody chose one. */
  const chosenNow: Effect.Effect<string | null> = input.pinned === undefined ? Effect.succeed(null) : Ref.get(input.pinned)

  return definePlugin({
    id: 'fixture-accounts',
    version: '1.0.0',
    operations: [
      agentExternalAccount,
      agentExternalAccountFailed,
      routingOf,
      nextOf,
      listedOf,
      ...(input.reported === undefined ? [] : [agentExternalRateLimits]),
      ...(input.carried === undefined ? [] : [agentExternalSessionCarry]),
      ...(input.planSpent === undefined ? [] : [agentExternalPlanCheck]),
    ],
    setup: Effect.succeed([
      ...(input.reported === undefined ? [] : [rateLimitsRecorder(input.reported)]),
      ...(input.carried === undefined ? [] : [sessionCarrier(input.carried, input.copies ?? true)]),
      ...(input.planSpent === undefined ? [] : [planChecker(input.planSpent)]),
      contribute(agentExternalAccount).impl({
        name: 'lease',
        run: request =>
          Effect.gen(function* () {
            const environmentOf = (id: string) => ({ CLAUDE_CONFIG_DIR: `${input.profiles}/${id}`, ANTHROPIC_API_KEY: null })
            const spent = yield* cannotTake
            // A person's choice for the thread comes first, as `accounts.useForThread` makes it: it is leased ahead of a
            // session's cache, so a turn that offers the account a live session runs on is answered with the chosen one. An
            // account that cannot take a turn is skipped as routing skips it, and the choice holds for a later pause.
            const chosen = yield* chosenNow
            if (chosen !== null && !spent.has(chosen) && request.requiredAccount === undefined && !request.exclude.includes(chosen)) {
              yield* selected(chosen)
              return { account: chosen, environment: environmentOf(chosen), pick: { by: 'pinned' as const, strategy: null, skipped: [] } }
            }
            if (input.asked !== undefined && request.warmAccount !== undefined) {
              yield* input.asked
              yield* selected(request.warmAccount)

              return { account: request.warmAccount, environment: environmentOf(request.warmAccount) }
            }
            const refused = new Set((yield* Ref.get(input.refused)).map(entry => entry.account))
            const account = (yield* Ref.get(input.preference)).find(id => !request.exclude.includes(id) && !refused.has(id) && !spent.has(id))
            if (account === undefined)
              return yield* new ExternalAccountUnavailable({
                agent: request.agent,
                message: `every account refused: ${[...refused].join(', ')}`,
                hint: 'Add another account.',
              })
            yield* selected(account)

            return { account, environment: environmentOf(account) }
          }),
      }),
      contribute(agentExternalAccountFailed).impl({
        name: 'refused',
        run: request =>
          Effect.as(
            Ref.update(input.refused, entries => [...entries, { account: request.account, reason: request.reason }]),
            { retry: true },
          ),
      }),
      // The three reads a turn's pause makes: they answer from the state the leases wrote, and record nothing.
      contribute(routingOf).impl({
        name: 'fixture',
        run: () =>
          Effect.gen(function* () {
            const [chosen, routed] = [yield* chosenNow, yield* routedNow]
            const rows = new Map<string, { kind: string; account: string; pinned: boolean; setBy: 'person' | 'agent'; standIn?: string }>()
            if (routed !== null) rows.set(kindOf(routed), { kind: kindOf(routed), account: routed, pinned: false, setBy: 'agent' })
            if (chosen !== null) {
              const kind = kindOf(chosen)
              // The account the last turn ran as in place of the choice, when it is of the same kind.
              const stood = routed !== null && kindOf(routed) === kind && routed !== chosen ? routed : undefined
              rows.set(kind, { kind, account: chosen, pinned: true, setBy: 'person', ...(stood === undefined ? {} : { standIn: stood }) })
            }

            return { accounts: [...rows.values()] }
          }),
      }),
      contribute(nextOf).impl({
        name: 'fixture',
        run: request =>
          Effect.gen(function* () {
            const [chosen, routed, spent] = [yield* chosenNow, yield* routedNow, yield* cannotTake]
            // One kind at a time, as the plugin ranks it (`pinnedFor` reads the thread's row of that kind): a choice of
            // another kind says nothing about the accounts of this one.
            const ofKind = (id: string | null) =>
              id === null || (request.kind !== undefined && kindOf(id) !== request.kind) ? null : id
            const usable = [ofKind(chosen), ofKind(routed)].find((id): id is string => id !== null && !spent.has(id)) ?? null

            return {
              next: usable === null ? null : { account: usable },
              others: [],
              spent: [...spent].map(account => ({ account })),
            }
          }),
      }),
      contribute(listedOf).impl({
        name: 'fixture',
        run: () => Effect.succeed(Object.entries(input.kinds ?? {}).map(([id, kind]) => ({ account: { id, kind } }))),
      }),
    ]),
  })
}

/** Closes the warm sessions of a home, as a server making room does, and waits until they left. */
const closeSessions = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fs.readDirectory(path.join(home, 'agent-runtimes', 'keepers')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    yield* Effect.forEach(
      names.filter(name => name.startsWith('session-') && name.endsWith('.json') && !name.endsWith('.wake.json')).map(name => name.slice(0, -'.json'.length)),
      runId => Effect.flatMap(KeeperClient.find({ home, runId }), record => (Option.isSome(record) ? KeeperClient.reap(record.value) : Effect.void)),
      { discard: true },
    )
  }).pipe(Effect.ignore)

const linesOf = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, fs =>
    fs.readFileString(file).pipe(
      Effect.map(text => text.split('\n').filter(Boolean)),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    ),
  )

/**
 * A thread whose first turn ran on `ok` and left its session open there, then a second message leased on `spare`.
 * `between` runs before that message; `asked` while its turn decides whether the open session takes it.
 */
const secondOnSpare = (options: { readonly between?: 'closes'; readonly asked?: 'closes'; readonly copies?: boolean }) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<NodeServices.NodeServices>()
    const dirs = yield* scratch
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const beside = (name: string) => path.join(path.dirname(dirs.home), name)
    const files = { spawns: beside('spawns.log'), profiles: beside('profiles.log') }
    const script = yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
    const claude = beside('claude')
    yield* fs.writeFileString(
      claude,
      `#!/bin/sh\nexec env FAKE_CLI_SPAWNS='${files.spawns}' FAKE_WARM_PROFILES='${files.profiles}' '${process.execPath}' '${script}' "$@"\n`,
    )
    yield* fs.chmod(claude, 0o755)
    yield* reapedAtEnd(dirs.home)
    const close = closeSessions(dirs.home).pipe(Effect.provideContext(services))
    const profiles = `${dirs.home}/profiles`
    const preference = yield* Ref.make<ReadonlyArray<string>>(['ok'])
    const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
    const carried = yield* Ref.make<ReadonlyArray<Carried>>([])
    const router = accountRouter({
      profiles,
      preference,
      refused,
      carried,
      copies: options.copies ?? true,
      asked: options.asked === 'closes' ? close : Effect.void,
    })

    return yield* session(
      { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true }, plugins: [router] },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'an open session' })
        yield* post(thread.id, 'first')
        yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
        if (options.between === 'closes') yield* close
        yield* Ref.set(preference, ['spare'])
        yield* post(thread.id, 'second')
        const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })

        return {
          run: yield* kernel.invoke(runsGet, { runId: started.runId }),
          carried: yield* Ref.get(carried),
          spawns: yield* linesOf(files.spawns),
          ranIn: (yield* linesOf(files.profiles)).map(profile => profile.slice(profiles.length + 1)),
          text: textOf(yield* messagesOf(thread.id)),
        }
      }),
    )
  })

const textOf = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : []))).join('\n')

const markers = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Extension' && part.kind === sessionMarkerKind ? [part.data] : [])))

const post = (threadId: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] }))

const messagesOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page => page.messages))

describe.concurrent('external turns run as an account', () => {
  live('a spend-limit refusal moves the turn to another account instead of failing it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const profiles = `${dirs.home}/profiles`
      const preference = yield* Ref.make<ReadonlyArray<string>>(['spend-limited', 'ok'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      yield* session(
        { ...dirs, mode: 'claude', plugins: [accountRouter({ profiles, preference, refused })] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'spend limit' })
          yield* post(thread.id, 'first')
          const first = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          assert.strictEqual(first.state, 'completed')
          assert.deepStrictEqual(yield* Ref.get(refused), [{ account: 'spend-limited', reason: 'quota' }])
          const run = yield* kernel.invoke(runsGet, { runId: first.runId })
          assert.deepInclude(run.output, { account: 'ok' })
        }),
      )
    }),
  )

  live('a quota refusal before any output moves the turn to the next account, in its own profile', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const profiles = `${dirs.home}/profiles`
      const preference = yield* Ref.make<ReadonlyArray<string>>(['exhausted', 'ok', 'spare'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      const reported = yield* Ref.make<ReadonlyArray<Reported>>([])
      yield* session(
        { ...dirs, mode: 'claude', plugins: [accountRouter({ profiles, preference, refused, reported })] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'accounts' })
          yield* post(thread.id, 'first')
          const first = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          assert.strictEqual(first.state, 'completed')
          assert.deepStrictEqual(yield* Ref.get(refused), [{ account: 'exhausted', reason: 'quota' }])
          // Each attempt's rate_limit_event reached the seam for the account that attempt ran as: no probe process.
          assert.deepStrictEqual(yield* Ref.get(reported), [
            { account: 'exhausted', windows: [{ id: 'five_hour', usedPercent: null, resetsAt: 1_764_000_000_000, status: 'rejected' }] },
            { account: 'ok', windows: [{ id: 'five_hour', usedPercent: 42, resetsAt: 1_792_833_000_000, status: 'allowed' }] },
          ])
          const run = yield* kernel.invoke(runsGet, { runId: first.runId })
          assert.deepInclude(run.output, { account: 'ok' })
          const afterFirst = yield* messagesOf(thread.id)
          assert.include(textOf(afterFirst), `prompt:first resume:none cwd:`)
          assert.include(textOf(afterFirst), `profile:${profiles}/ok`)
          assert.notInclude(textOf(afterFirst), 'usage limit', 'the refused attempt posted no content')
          assert.deepStrictEqual(markers(afterFirst).at(-1), {
            agent: 'claude-code',
            sessionId: 'sess-1',
            account: 'ok',
            thread: thread.id,
            skillNamesOnly: true,
          })

          // Same account next turn: the session resumes. Another account, with no plugin to carry the session into its
          // profile: a fresh session, told what it continues before the pending message.
          yield* post(thread.id, 'second')
          yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          assert.include(textOf(yield* messagesOf(thread.id)), 'prompt:second resume:sess-1')
          yield* Ref.set(preference, ['spare'])
          yield* post(thread.id, 'third')
          yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          const text = textOf(yield* messagesOf(thread.id))
          assert.include(text, 'prompt:<conversation-context source="notrecode">')
          assert.include(text, 'the earlier session ran as ok and could not be carried to spare')
          assert.match(text, /## Latest messages to you\n\n\[seq \d+\] first\n\n\[seq \d+\] second\n\n## Your latest answers/u)
          assert.match(text, /## Your latest answers\n\n\[seq \d+\] prompt:first resume:none[^]*\[seq \d+\] prompt:second resume:sess-1/u)
          assert.include(text, '</conversation-context>\n\nthird resume:none')
          assert.include(text, `profile:${profiles}/spare`)
          // The run list names the account each turn ran on, not the one the thread's session ran as when it started.
          const listed = yield* kernel.invoke(runsList, { threadId: thread.id, limit: 10 })
          const ranOn = listed.toSorted((left, right) => left.createdAt - right.createdAt).map(each => each.agent?.account)
          assert.deepStrictEqual(ranOn, ['ok', 'ok', 'spare'])
          for (const each of listed) assert.deepStrictEqual((yield* kernel.invoke(runsGet, { runId: each.runId })).agent, each.agent)
        }),
      )
    }),
  )

  // Owner 2026-12-11: a timeout moved a thread to another Claude account, whose profile lacked the session, and the agent
  // answered "resume" with no memory of the work.
  live('a turn moved to another account resumes the session the account plugin carried into its profile', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const profiles = `${dirs.home}/profiles`
      const preference = yield* Ref.make<ReadonlyArray<string>>(['ok'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      const carried = yield* Ref.make<ReadonlyArray<Carried>>([])
      yield* session(
        { ...dirs, mode: 'claude', plugins: [accountRouter({ profiles, preference, refused, carried })] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'carry' })
          yield* post(thread.id, 'first')
          yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true, message: { parts: [{ _tag: 'Text', text: 'second' }] } })
          assert.deepStrictEqual(yield* Ref.get(carried), [], 'the same account resumes without a carry')
          yield* Ref.set(preference, ['spare'])
          yield* post(thread.id, 'third')
          yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          assert.deepStrictEqual(yield* Ref.get(carried), [{ sessionId: 'sess-1', from: 'ok', to: 'spare' }])
          const messages = yield* messagesOf(thread.id)
          assert.include(textOf(messages), 'prompt:third resume:sess-1')
          assert.include(textOf(messages), `profile:${profiles}/spare`)
          // The session is marked again under the account it now lives in, so the next turn on it needs no carry. It keeps the
          // skill names it was opened with: a change of its launch would write its whole prompt cache again.
          assert.deepStrictEqual(markers(messages).at(-1), {
            agent: 'claude-code',
            sessionId: 'sess-1',
            account: 'spare',
            thread: thread.id,
            skillNamesOnly: true,
          })
          yield* post(thread.id, 'fourth')
          yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          assert.lengthOf(yield* Ref.get(carried), 1)
          assert.include(textOf(yield* messagesOf(thread.id)), 'prompt:fourth resume:sess-1')
          // A fresh session a person asks for still recalls the thread, and says why it is new.
          yield* post(thread.id, 'fifth')
          yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true, freshSession: true })
          const fresh = textOf(yield* messagesOf(thread.id))
          assert.include(fresh, 'new claude-code session: a fresh session was asked for')
          assert.include(fresh, '</conversation-context>\n\nfifth resume:none')
        }),
      )
    }),
  )

  // 2026-12-19: a turn refused on one account counted its session's spend again on the account that took it over.
  live('a turn that moves to another account with its session counts what the refused attempt spent once', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const beside = (name: string) => path.join(path.dirname(dirs.home), name)
      const script = yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
      const claude = beside('claude')
      yield* fs.writeFileString(
        claude,
        `#!/bin/sh\nexec env FAKE_WARM_LEDGER=1 FAKE_WARM_TOTALS='${beside('totals.json')}' '${process.execPath}' '${script}' "$@"\n`,
      )
      yield* fs.chmod(claude, 0o755)
      yield* reapedAtEnd(dirs.home)
      const preference = yield* Ref.make<ReadonlyArray<string>>(['spent', 'ok'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      const carried = yield* Ref.make<ReadonlyArray<Carried>>([])
      const plugins = [accountRouter({ profiles: `${dirs.home}/profiles`, preference, refused, carried })]
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true }, plugins },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'counted once' })
          const turn = (text: string) =>
            Effect.gen(function* () {
              yield* post(thread.id, text)
              const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })

              return yield* kernel.invoke(runsGet, { runId: started.runId })
            })
          assert.deepInclude((yield* turn('first')).output, { account: 'spent' })
          const moved = yield* turn('REFUSED')
          assert.strictEqual(moved.state, 'completed', moved.reason ?? '')
          assert.deepInclude(moved.output, { account: 'ok' })
          assert.deepStrictEqual(yield* Ref.get(refused), [{ account: 'spent', reason: 'quota' }])
          assert.deepStrictEqual(yield* Ref.get(carried), [{ sessionId: 'warm-1', from: 'spent', to: 'ok' }])
          // Three prompts of 104 tokens: the first turn and the refused attempt on one account, the answer on the other.
          const usage = yield* kernel.invoke(usageReport, { groupBy: 'account' })
          const spentOn = (account: string) => usage.groups.find(group => group.key === account)
          assert.deepInclude(spentOn('spent'), { calls: 2, inputTokens: 208 })
          assert.deepInclude(spentOn('ok'), { calls: 1, inputTokens: 104 })
        }),
      )
    }),
  )

  live('a session the CLI cannot find runs the turn again in a fresh session, told what it continues', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const profiles = `${dirs.home}/profiles`
      const preference = yield* Ref.make<ReadonlyArray<string>>(['ok'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      const carried = yield* Ref.make<ReadonlyArray<Carried>>([])
      yield* session(
        { ...dirs, mode: 'claude', plugins: [accountRouter({ profiles, preference, refused, carried })] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'lost' })
          yield* post(thread.id, 'first')
          yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          // The carry says it copied the session, but the new profile cannot load it.
          yield* Ref.set(preference, ['amnesiac'])
          yield* post(thread.id, 'second')
          const second = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          assert.strictEqual(second.state, 'completed')
          const text = textOf(yield* messagesOf(thread.id))
          assert.include(text, 'prompt:<conversation-context source="notrecode">')
          assert.include(text, 'could not find the earlier session')
          assert.include(text, '</conversation-context>\n\nsecond resume:none')
        }),
      )
    }),
  )

  live('when every account is refused, the run fails with the router message and its way out', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const preference = yield* Ref.make<ReadonlyArray<string>>(['exhausted'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      yield* session(
        { ...dirs, mode: 'claude', plugins: [accountRouter({ profiles: `${dirs.home}/profiles`, preference, refused })] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'accounts' })
          yield* post(thread.id, 'go')
          const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          assert.strictEqual(started.state, 'failed')
          const run = yield* kernel.invoke(runsGet, { runId: started.runId })
          assert.match(run.reason ?? '', /every account refused: exhausted/)
          assert.match(run.reason ?? '', /Add another account/)
        }),
      )
    }),
  )
})

// 2026-12-24, 16:00 to 17:00: 15 of 19 session copies were for a message its thread's open session then took.
describe.concurrent('a message leased on another account than the open session of its thread', () => {
  const oneCopy = [{ sessionId: 'warm-1', from: 'ok', to: 'spare' }]

  live('joins that session, and nothing is copied', () =>
    Effect.gen(function* () {
      const second = yield* secondOnSpare({})
      assert.strictEqual(second.run.state, 'completed', second.run.reason ?? '')
      assert.deepInclude(second.run.output, { account: 'ok' })
      assert.lengthOf(second.spawns, 1)
      assert.deepStrictEqual(second.carried, [])
    }),
  )

  live('copies the session once when it closed before, and resumes it on the leased account', () =>
    Effect.gen(function* () {
      const second = yield* secondOnSpare({ between: 'closes' })
      assert.strictEqual(second.run.state, 'completed', second.run.reason ?? '')
      assert.deepInclude(second.run.output, { account: 'spare' })
      assert.deepStrictEqual(second.carried, oneCopy)
      assert.deepStrictEqual(second.ranIn, ['ok', 'spare'])
      assert.include(second.spawns[1] ?? '', '--resume warm-1')
    }),
  )

  live('copies the session once when it closes while the message is on its way to it', () =>
    Effect.gen(function* () {
      const second = yield* secondOnSpare({ asked: 'closes' })
      assert.strictEqual(second.run.state, 'completed', second.run.reason ?? '')
      assert.deepInclude(second.run.output, { account: 'spare' }, 'counted on the account that answered')
      assert.deepStrictEqual(second.carried, oneCopy)
      assert.deepStrictEqual(second.ranIn, ['ok', 'spare'])
      assert.include(second.spawns[1] ?? '', '--resume warm-1')
    }),
  )

  live('starts one fresh session, told what it continues, when the copy fails', () =>
    Effect.gen(function* () {
      const second = yield* secondOnSpare({ between: 'closes', copies: false })
      assert.strictEqual(second.run.state, 'completed', second.run.reason ?? '')
      assert.deepStrictEqual(second.carried, oneCopy, 'the failed copy is not tried again')
      assert.lengthOf(second.spawns, 2)
      assert.notInclude(second.spawns[1] ?? '', '--resume')
      assert.include(second.text, 'the earlier session ran as ok and could not be carried to spare')
    }),
  )
})

// Owner 2026-12-23: "it looks like we used the extra usage first on that account.. that sucks + i didnt want to use it at all".
describe.concurrent('a running turn whose plan is spent', () => {
  live('is stopped at its own report and goes on as another account when it had produced nothing', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const profiles = `${dirs.home}/profiles`
      const preference = yield* Ref.make<ReadonlyArray<string>>(['billed', 'ok'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      const reported = yield* Ref.make<ReadonlyArray<Reported>>([])
      yield* session(
        { ...dirs, mode: 'claude', plugins: [accountRouter({ profiles, preference, refused, reported, planSpent: billedSince(reported) })] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'billed' })
          yield* post(thread.id, 'first')
          const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          const run = yield* kernel.invoke(runsGet, { runId: started.runId })
          assert.strictEqual(run.state, 'completed', run.reason ?? '')
          assert.deepInclude(run.output, { account: 'ok' })
          assert.include(textOf(yield* messagesOf(thread.id)), `profile:${profiles}/ok`)
        }),
      )
    }),
  )

  live('is stopped after it answered too, and says when the plan is back instead of starting over elsewhere', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const profiles = `${dirs.home}/profiles`
      const preference = yield* Ref.make<ReadonlyArray<string>>(['billed', 'ok'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      const reported = yield* Ref.make<ReadonlyArray<Reported>>([])
      yield* session(
        { ...dirs, mode: 'claude', plugins: [accountRouter({ profiles, preference, refused, reported, planSpent: billedSince(reported) })] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'billed' })
          yield* post(thread.id, 'answer-first')
          const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          const run = yield* kernel.invoke(runsGet, { runId: started.runId })
          assert.strictEqual(run.state, 'failed')
          assert.match(run.reason ?? '', /plan spent until 2026-12-23T20:00:00\.000Z/)
          assert.match(run.reason ?? '', /work so far is kept/)
          const text = textOf(yield* messagesOf(thread.id))
          assert.notInclude(text, `profile:${profiles}/ok`)
          const pid = Number(/half done pid:(\d+)/u.exec(text)?.[1])
          assert.isAbove(pid, 0)
          assert.isFalse(yield* runs(pid), 'the CLI is gone, so nothing more is billed')
        }),
      )
    }),
  )

  live('is asked about again while its CLI reports nothing', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const held = `${dirs.home}-held`
      const preference = yield* Ref.make<ReadonlyArray<string>>(['ok'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      // The plan fills up while the CLI works in silence: another reading says so, not this CLI.
      const planSpent = { of: () => fs.exists(`${held}.started`).pipe(Effect.orElseSucceed(() => false)), nextCheckMs: 20 }
      const plugins = [accountRouter({ profiles: `${dirs.home}/profiles`, preference, refused, planSpent })]
      yield* session(
        { ...dirs, mode: 'claude', runtimeOptions: { model: 'sonnet' }, plugins },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'silent' })
          yield* post(thread.id, `wait-for:${held}`)
          const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          const run = yield* kernel.invoke(runsGet, { runId: started.runId })
          assert.strictEqual(run.state, 'failed')
          // The model asked for, or the one the CLI reported when its first line was read before the check.
          assert.match(run.reason ?? '', /stopped on account ok \((?:sonnet|claude-sonnet-4-5)\): plan spent until/)
          assert.match(run.reason ?? '', /every account refused/, 'the reason no other account took it')
        }),
      )
    }),
  )

  live('is stopped in a warm session as well, with the CLI that would answer the next message', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const beside = (name: string) => path.join(path.dirname(dirs.home), name)
      const script = yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
      const [claude, spawns, inputs] = [beside('claude'), beside('spawns.log'), beside('inputs.log')]
      yield* fs.writeFileString(
        claude,
        `#!/bin/sh\nexec env FAKE_CLI_SPAWNS='${spawns}' FAKE_WARM_INPUTS='${inputs}' FAKE_WARM_GATE='${beside('never')}' '${process.execPath}' '${script}' "$@"\n`,
      )
      yield* fs.chmod(claude, 0o755)
      yield* reapedAtEnd(dirs.home)
      const preference = yield* Ref.make<ReadonlyArray<string>>(['ok'])
      const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
      const planSpent = { of: () => fs.exists(inputs).pipe(Effect.orElseSucceed(() => false)), nextCheckMs: 20 }
      const plugins = [accountRouter({ profiles: `${dirs.home}/profiles`, preference, refused, planSpent })]
      yield* session(
        { ...dirs, mode: 'claude', keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true }, plugins },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'warm' })
          yield* post(thread.id, 'go')
          const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
          const run = yield* kernel.invoke(runsGet, { runId: started.runId })
          assert.strictEqual(run.state, 'failed')
          assert.match(run.reason ?? '', /plan spent until/)
          const pids = (yield* fs.readFileString(spawns)).split('\n').flatMap(line => (line === '' ? [] : [Number(line.split(' ')[0])]))
          assert.lengthOf(pids, 1)
          assert.isFalse(yield* runs(pids[0] ?? 0))
        }),
      )
    }),
  )
})

/** The route a turn states: the model a person picked, and the account it runs on (`agent-loop.modelRoute`). */
interface StatedRoute {
  readonly model: string
  readonly account: string | null
  readonly effort: null
}

/**
 * The warm Claude Code of a scratch home, its logs, and the account stand-in whose `pinned` a test sets as a person's
 * choice of account for the thread (`accounts.useForThread`). `FAKE_WARM_GATE` holds every result until `gate` exists, so
 * a test chooses an account while the CLI still answers; `FAKE_WARM_TASK_GATE` names a file no test writes, so the task a
 * message containing BACKGROUND starts keeps running. `profile` names the agent each turn carries, so a test holds a
 * turn to the accounts its agent may use; the accounts are `ok` and `spare` of the claude kind, `gpt` of the codex one.
 */
const warmAccounts = (options: { readonly profile?: string } = {}) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const beside = (name: string) => path.join(path.dirname(dirs.home), name)
    const files = {
      spawns: beside('spawns.log'),
      profiles: beside('profiles.log'),
      inputs: beside('inputs.log'),
      gate: beside('gate'),
      tasks: beside('task-gate'),
    }
    const script = yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
    const claude = beside('claude')
    yield* fs.writeFileString(
      claude,
      `#!/bin/sh\nexec env FAKE_CLI_SPAWNS='${files.spawns}' FAKE_WARM_PROFILES='${files.profiles}' FAKE_WARM_INPUTS='${files.inputs}' FAKE_WARM_GATE='${files.gate}' FAKE_WARM_TASK_GATE='${files.tasks}' '${process.execPath}' '${script}' "$@"\n`,
    )
    yield* fs.chmod(claude, 0o755)
    yield* reapedAtEnd(dirs.home)
    const profiles = `${dirs.home}/profiles`
    const preference = yield* Ref.make<ReadonlyArray<string>>(['ok'])
    const refused = yield* Ref.make<ReadonlyArray<Refused>>([])
    const carried = yield* Ref.make<ReadonlyArray<Carried>>([])
    const pinned = yield* Ref.make<string | null>(null)
    const stored = yield* Ref.make<Stored>({ lastUsedAt: [], sticky: [] })
    const spent = yield* Ref.make<ReadonlyArray<string>>([])
    /** The agent every turn of this fixture carries, when a case names one. */
    const named = options.profile === undefined ? {} : { profile: options.profile }
    /** The gate the CLI's result waits on, and its release. */
    const atGate = Effect.gen(function* () {
      const kernel = yield* Kernel
      const thread = yield* kernel.invoke(threadsCreate, { title: 'a choice' })
      /**
       * One message whose turn the CLI holds at the gate, once it read it: the turn runs when this returns. `stated`
       * names the route the turn asks for, as a person's model picker does when it picks the account with the model.
       */
      const held = (text: string, stated: { readonly route?: StatedRoute } = {}) =>
        Effect.gen(function* () {
          yield* post(thread.id, text)
          const running = yield* Effect.forkChild(
            kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true, ...named, ...stated }),
          )
          yield* linesOf(files.inputs).pipe(
            Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: lines => lines.length > 0, times: 200 }),
            Effect.timeout('10 seconds'),
          )

          return running
        })
      /** A second turn of the same thread, once the first left. */
      const again = (text: string) =>
        Effect.gen(function* () {
          yield* post(thread.id, text)

          return yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true, ...named })
        })
      const open = fs.writeFileString(files.gate, '')

      return { kernel, thread, held, again, open }
    })

    return {
      dirs,
      files,
      profiles,
      carried,
      pinned,
      stored,
      spent,
      atGate,
      options: {
        ...dirs,
        mode: 'claude' as const,
        keepers: true,
        claudeBinary: claude,
        runtimeOptions: { claudeSessions: true },
        plugins: [accountRouter({ profiles, preference, refused, carried, pinned, stored, spent, kinds: { ok: 'claude', spare: 'claude', gpt: 'codex' } })],
      },
    }
  })

// Owner 2027-01-01 (row h6v2t9mk): a pin silently did nothing while the thread's warm session lived, and the next turn
// joined the CLI on the old account. A choice that reaches a running turn ends its session at the pause, between two turns.
describe.concurrent('a thread whose account a person chose', () => {
  live('ends its warm session at the pause, and the next turn starts a CLI on the chosen account', () =>
    Effect.gen(function* () {
      const warm = yield* warmAccounts()
      yield* session(
        warm.options,
        Effect.gen(function* () {
          const at = yield* warm.atGate
          // A person chooses another account for the thread while this turn runs, then the CLI answers it.
          const running = yield* at.held('first')
          yield* Ref.set(warm.pinned, 'spare')
          yield* at.open
          const first = yield* Fiber.join(running)
          assert.strictEqual(first.state, 'completed')
          const left = yield* sessionsOf(warm.dirs.home).pipe(
            Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: names => names.length === 0, times: 100 }),
          )
          assert.deepStrictEqual(left, [], 'the session the choice left behind ended at its pause')
          // The next turn starts a CLI on the chosen account and resumes the conversation the other one left.
          const second = yield* at.again('second')
          assert.strictEqual(second.state, 'completed', (yield* at.kernel.invoke(runsGet, { runId: second.runId })).reason ?? '')
          assert.deepInclude((yield* at.kernel.invoke(runsGet, { runId: second.runId })).output, { account: 'spare' })
          assert.deepStrictEqual(yield* Ref.get(warm.carried), [{ sessionId: 'warm-1', from: 'ok', to: 'spare' }])
          const spawns = yield* linesOf(warm.files.spawns)
          assert.lengthOf(spawns, 2, 'one claude per turn, none beside the session')
          assert.include(spawns[1] ?? '', '--resume warm-1')
          assert.deepStrictEqual(
            (yield* linesOf(warm.files.profiles)).map(profile => profile.slice(warm.profiles.length + 1)),
            ['ok', 'spare'],
          )
        }),
      )
    }),
  )

  live('keeps its warm session while its background task works, and that choice waits for a later pause', () =>
    Effect.gen(function* () {
      const warm = yield* warmAccounts()
      yield* session(
        warm.options,
        Effect.gen(function* () {
          const at = yield* warm.atGate
          // A task runs in the session when the choice reaches it: ending the session would cut the command it runs.
          const running = yield* at.held('BACKGROUND first')
          yield* Ref.set(warm.pinned, 'spare')
          yield* at.open
          const first = yield* Fiber.join(running)
          assert.strictEqual(first.state, 'completed')
          const [name] = yield* sessionsOf(warm.dirs.home)
          const record = yield* KeeperClient.find({ home: warm.dirs.home, runId: (name ?? '').slice(0, -'.json'.length) })
          assert.isAbove(Option.getOrThrow(record).background?.tasks ?? 0, 0, 'the session’s task still runs')
          // Looked at again and again: a pause that cut it would end the task's CLI within a step or two.
          const kept = yield* sessionsOf(warm.dirs.home).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), times: 20 }))
          assert.lengthOf(kept, 1, 'the session whose background task works stays')
        }),
      )
    }),
  )
})

// Owner 2027-01-01 (row h6v2t9mk, review): the pause asked the account plugin a question that records a selection, so a
// thread nobody pinned got a second one at every finished turn — the account's last-used time, the thread's routing row,
// a quota probe — and could move account there. The pause reads the choice now, and writes nothing.
describe.concurrent('the pause of a warm session', () => {
  live('leaves the account store as it was: the turn selected once, and the pause recorded nothing', () =>
    Effect.gen(function* () {
      const warm = yield* warmAccounts()
      yield* session(
        warm.options,
        Effect.gen(function* () {
          const at = yield* warm.atGate
          const running = yield* at.held('first')
          yield* at.open
          const first = yield* Fiber.join(running)
          assert.strictEqual(first.state, 'completed')
          // One selection for the turn, and the thread's own row: a thread nobody pinned selects nothing at its pause.
          assert.deepStrictEqual(
            yield* Ref.get(warm.stored),
            { lastUsedAt: ['ok'], sticky: [['claude', 'ok']] },
            'the finished turn recorded no second selection',
          )
        }),
      )
    }),
  )

  live('keeps its warm session while the account a person chose cannot take a turn', () =>
    Effect.gen(function* () {
      const warm = yield* warmAccounts()
      yield* session(
        warm.options,
        Effect.gen(function* () {
          const at = yield* warm.atGate
          const running = yield* at.held('first')
          // A person chooses an account that is spent by the end of the turn: the next turn would run where the session
          // already lives, so nothing was left behind and the session stays.
          yield* Ref.set(warm.pinned, 'spare')
          yield* Ref.set(warm.spent, ['spare'])
          yield* at.open
          const first = yield* Fiber.join(running)
          assert.strictEqual(first.state, 'completed')
          const kept = yield* sessionsOf(warm.dirs.home).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), times: 20 }))
          assert.lengthOf(kept, 1, 'the session the choice cannot move stays')
        }),
      )
    }),
  )

  // A thread used a Codex account once, so its routing rows name a Codex account besides the Claude one the session runs
  // on: that row is pinned, and it says nothing about a Claude turn, which no Codex account can take.
  live('keeps its warm session while the account a person chose is of another kind', () =>
    Effect.gen(function* () {
      const warm = yield* warmAccounts()
      yield* session(
        warm.options,
        Effect.gen(function* () {
          const at = yield* warm.atGate
          const running = yield* at.held('first')
          yield* Ref.set(warm.pinned, 'gpt')
          yield* at.open
          const first = yield* Fiber.join(running)
          assert.strictEqual(first.state, 'completed')
          const kept = yield* sessionsOf(warm.dirs.home).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), times: 20 }))
          assert.lengthOf(kept, 1, 'the session of the kind the thread runs stays')
        }),
      )
    }),
  )

  // The agent of the thread runs only as the accounts it names: a choice outside them is refused by the lease that follows,
  // so the next turn runs where the session already lives and ending it gains nothing.
  live('keeps its warm session while the account a person chose is outside the accounts its agent may use', () =>
    Effect.gen(function* () {
      const warm = yield* warmAccounts({ profile: 'claude-limited' })
      yield* session(
        {
          ...warm.options,
          agentLoop: { agents: [{ id: 'claude-limited', harness: 'claude-code', account: { ids: ['ok', 'other'], rest: 'stop' } }] },
        },
        Effect.gen(function* () {
          const at = yield* warm.atGate
          const running = yield* at.held('first')
          yield* Ref.set(warm.pinned, 'spare')
          yield* at.open
          const first = yield* Fiber.join(running)
          assert.strictEqual(first.state, 'completed')
          const kept = yield* sessionsOf(warm.dirs.home).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), times: 20 }))
          assert.lengthOf(kept, 1, 'the session whose agent cannot run as the choice stays')
        }),
      )
    }),
  )

  // A thread whose model route names an account runs every turn on that one (`RoutePick`): the choice for the thread is
  // overruled by it, so the session it lives in is not left behind either.
  live('keeps its warm session while its thread’s route names the account its turns run on', () =>
    Effect.gen(function* () {
      const warm = yield* warmAccounts()
      yield* session(
        warm.options,
        Effect.gen(function* () {
          const at = yield* warm.atGate
          const running = yield* at.held('first', { route: { model: 'claude-code/claude-opus-5-5', account: 'ok', effort: null } })
          yield* Ref.set(warm.pinned, 'spare')
          yield* at.open
          const first = yield* Fiber.join(running)
          assert.strictEqual(first.state, 'completed')
          const kept = yield* sessionsOf(warm.dirs.home).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), times: 20 }))
          assert.lengthOf(kept, 1, 'the session of a turn bound to a route’s account stays')
        }),
      )
    }),
  )
})
