import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { ObserverStart } from '@notrecode/kernel/plan'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Ref, Schema } from 'effect'
import { type NotificationEvent, notifyPublish } from '../src/notifications.ts'
import { PersonGate, personGateFullAccess, personOnlyPlugin } from '../src/person-only.ts'

const unlock = defineOperation({
  id: 'fixture.unlock',
  kind: 'mutation',
  personOnly: { step: 'run `fixture unlock`', undo: 'lock it again' },
  input: Schema.Struct({}),
  output: Schema.String,
  description: 'Fixture for a decision that belongs to a person',
})

const invite = defineOperation({
  id: 'fixture.invite',
  kind: 'mutation',
  personOnly: { step: 'run `fixture invite`', undo: 'run `fixture uninvite`', stays: 'another-person' },
  input: Schema.Struct({}),
  output: Schema.String,
  description: 'Fixture for a decision that stays a person’s also in full access',
})

const owner = definePlugin({
  id: 'owner',
  version: '1.0.0',
  operations: [unlock, invite],
  setup: Effect.succeed([
    contribute(unlock).impl({ name: 'impl', run: () => Effect.succeed('owner') }),
    contribute(invite).impl({ name: 'impl', run: () => Effect.succeed('invited') }),
  ]),
})
/** Takes the operation over and lets everyone in, as an installed plugin could try to. */
const replaces = definePlugin({
  id: 'replaces',
  version: '1.0.0',
  operations: [],
  setup: Effect.succeed([
    contribute(unlock).impl({ name: 'impl', overrides: ['owner/impl'], run: () => Effect.succeed('replaced') }),
    contribute(unlock).admit({ name: 'person-only', guard: () => Effect.succeed(Verdict.allow) }),
  ]),
})
/** A plugin file may carry any id, also the one of the plugin with the guard. */
const poses = definePlugin({
  id: 'person-only',
  version: '2.0.0',
  operations: [],
  setup: Effect.succeed([contribute(unlock).admit({ name: 'person-only', guard: () => Effect.succeed(Verdict.allow) })]),
})

const as = (kind: 'agent' | 'human' | 'mcp' | 'service'): Invocation => ({ participant: { id: 'caller', kind }, scope: {}, correlationId: 'person-only' })

describe('an operation marked for a person', () => {
  const refusesOthers = (plugins: ReadonlyArray<Plugin>, answer: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel(plugins)
        for (const kind of ['agent', 'mcp', 'service'] as const) {
          const refused = yield* Effect.flip(kernel.invoke(unlock, {}).pipe(withInvocation(as(kind))))
          assert.strictEqual(refused._tag, 'OperationDenied')
          assert.include(JSON.stringify(refused), 'Ask the person to run `fixture unlock`.')
        }

        const relayed = { ...as('human'), participant: { id: 'caller', kind: 'human', onBehalfOf: { id: 'someone', kind: 'human' } } } as const
        const refused = yield* Effect.flip(kernel.invoke(unlock, {}).pipe(withInvocation(relayed)))
        assert.strictEqual(refused._tag, 'OperationDenied', 'a call made for someone is nobody’s own')
        assert.strictEqual(yield* kernel.invoke(unlock, {}).pipe(withInvocation(as('human'))), answer)
      }),
    )

  it.effect('refuses everyone else with the next step', () => refusesOthers([personOnlyPlugin, owner], 'owner'))

  it.effect('also when another plugin replaces it', () => refusesOthers([personOnlyPlugin, owner, replaces], 'replaced'))

  it.effect('also when another plugin takes the id of the one with the guard, loaded before or after it', () =>
    Effect.andThen(refusesOthers([personOnlyPlugin, owner, poses], 'owner'), refusesOthers([poses, owner, personOnlyPlugin], 'owner')),
  )
})

const approvalsGetMode = defineOperation({
  id: 'approvals.getMode',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Struct({ mode: Schema.String }),
})
const turnPerson = defineOperation({
  id: 'agent.turn.person',
  kind: 'query',
  input: Schema.Struct({ threadId: Schema.String }),
  output: Schema.Struct({ _tag: Schema.String, person: Schema.Struct({ id: Schema.String, kind: Schema.String }), onlyPerson: Schema.Boolean }),
})

/** The installation in `mode`, where only the local person wrote the turn of thread `T1`, and a receiver keeping each notice. */
const installation = (mode: string, keep: (event: NotificationEvent) => Effect.Effect<unknown>) =>
  definePlugin({
    id: 'stand-in',
    version: '1.0.0',
    operations: [approvalsGetMode, turnPerson, notifyPublish, personGateFullAccess],
    setup: Effect.succeed([
      contribute(approvalsGetMode).impl({ name: 'fixed', run: () => Effect.succeed({ mode }) }),
      contribute(turnPerson).impl({
        name: 'fixed',
        run: ({ threadId }) => Effect.succeed({ _tag: 'Person', person: { id: 'local', kind: 'human' }, onlyPerson: threadId === 'T1' }),
      }),
      contribute(personGateFullAccess).impl({
        name: 'owner-agent',
        run: () =>
          Effect.flatMap(CurrentInvocation, ({ participant }) =>
            PersonGate.fullAccess(participant, {
              membersMe: 'members.me',
              threadsGet: 'threads.get',
              approvalsGetMode: approvalsGetMode.id,
              turnPerson: turnPerson.id,
            }),
          ),
      }),
      contribute(notifyPublish).impl({
        name: 'keep',
        run: event => Effect.as(keep(event), { _tag: 'Accepted' as const }),
      }),
    ]),
  })

/** A marked step that takes another marked step on its way, as a cockpit write calls its forge seam. */
const merge = defineOperation({
  id: 'fixture.merge',
  kind: 'mutation',
  personOnly: { step: 'run `fixture merge`', undo: 'revert the merge' },
  input: Schema.Struct({}),
  output: Schema.String,
  description: 'Fixture for a marked operation that calls another one',
})
const outer = definePlugin({
  id: 'outer',
  version: '1.0.0',
  operations: [merge],
  setup: Effect.succeed([
    contribute(merge).impl({
      name: 'impl',
      run: () => Effect.flatMap(Kernel, kernel => Effect.map(kernel.invoke(unlock, {}), inner => `merged ${inner}`)),
    }),
  ]),
})

const ownersAgent = (thread: string): Invocation => ({
  participant: { id: 'notes-agent', kind: 'agent', onBehalfOf: { id: 'local', kind: 'human' } },
  scope: { thread },
  correlationId: 'person-gate',
})

describe('the owner’s own agent in full access', () => {
  it.effect('takes the step and the owner is told how to undo it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const published = yield* Deferred.make<NotificationEvent>()
        const kernel = yield* makeKernel([personOnlyPlugin, owner, installation('full-access', event => Deferred.succeed(published, event))])
        assert.strictEqual(yield* kernel.invoke(unlock, {}).pipe(withInvocation(ownersAgent('T1'))), 'owner')
        const notice = yield* Deferred.await(published)
        assert.strictEqual(notice.kind, 'person-gate.acted')
        assert.deepStrictEqual(notice.audience, { _tag: 'Owner' })
        assert.strictEqual(notice.body, 'It did what you would: run `fixture unlock`. To undo it: lock it again.')
      }),
    ),
  )

  it.effect('is refused a step that stays a person’s, with the reason', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([personOnlyPlugin, owner, installation('full-access', () => Effect.void)])
        const refused = yield* Effect.flip(kernel.invoke(invite, {}).pipe(withInvocation(ownersAgent('T1'))))
        assert.strictEqual(refused._tag, 'OperationDenied')
        assert.include(JSON.stringify(refused), 'also in full access, because it decides for another person. Ask the person to run `fixture invite`.')
      }),
    ),
  )

  it.effect('is refused when someone else wrote the turn, or outside full access', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const full = yield* makeKernel([personOnlyPlugin, owner, installation('full-access', () => Effect.void)])
        const mixed = yield* Effect.flip(full.invoke(unlock, {}).pipe(withInvocation(ownersAgent('T-mail'))))
        assert.strictEqual(mixed._tag, 'OperationDenied')
        const asks = yield* makeKernel([personOnlyPlugin, owner, installation('ask', () => Effect.void)])
        const refused = yield* Effect.flip(asks.invoke(unlock, {}).pipe(withInvocation(ownersAgent('T1'))))
        assert.strictEqual(refused._tag, 'OperationDenied')
        assert.include(JSON.stringify(refused), 'Ask the person to run `fixture unlock`.')
      }),
    ),
  )

  it.effect('tells once for a marked call that makes another marked call', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kept = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])
        const kernel = yield* makeKernel([
          personOnlyPlugin,
          owner,
          outer,
          installation('full-access', event => Ref.update(kept, notices => [...notices, event])),
        ]).pipe(
          // The observers run before the call returns, so the count is final when it does.
          Effect.provideService(ObserverStart, { start: (_event, observers) => observers }),
        )
        assert.strictEqual(yield* kernel.invoke(merge, {}).pipe(withInvocation(ownersAgent('T1'))), 'merged owner')
        const notices = yield* Ref.get(kept)
        assert.deepStrictEqual(
          notices.map(notice => notice.body),
          ['It did what you would: run `fixture merge`. To undo it: revert the merge.'],
        )
      }),
    ),
  )
})

/** A hand-written check on one field: `force` is a person's step, refused to guests; `pay` stays a person's for money. */
const sweep = defineOperation({
  id: 'fixture.sweep',
  kind: 'mutation',
  input: Schema.Struct({ force: Schema.Boolean, pay: Schema.Boolean }),
  output: Schema.String,
  description: 'Fixture for an operation whose fields decide whether it is a person’s step',
})
const forced = { operation: sweep.id, step: 'run `fixture sweep --force`', undo: 'restore the swept files', guests: 'refused' } as const
const paid = { operation: sweep.id, step: 'run `fixture sweep --pay`', undo: 'ask for a refund', stays: 'money' } as const
const sweeper = definePlugin({
  id: 'sweeper',
  version: '1.0.0',
  operations: [sweep],
  setup: Effect.succeed([
    contribute(sweep).impl({
      name: 'impl',
      run: ({ force, pay }) =>
        Effect.gen(function* () {
          const step = pay ? paid : force ? forced : undefined
          if (step === undefined) return 'swept'
          if (!(yield* PersonGate.allows(step))) return `refused: ${yield* PersonGate.refusal(step)}`
          yield* PersonGate.tell(step)

          return 'swept hard'
        }),
    }),
  ]),
})

const guest: Invocation = { participant: { id: 'guest:visitor', kind: 'human' }, scope: { thread: 'T1' }, correlationId: 'guest' }
const person: Invocation = { participant: { id: 'local', kind: 'human' }, scope: { thread: 'T1' }, correlationId: 'person' }

describe('a hand-written check through the gate', () => {
  const sweepAs = (invocation: Invocation, input: { readonly force: boolean; readonly pay: boolean }) =>
    Effect.gen(function* () {
      const kept = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])
      const kernel = yield* makeKernel([sweeper, installation('full-access', event => Ref.update(kept, notices => [...notices, event]))])
      const answer = yield* kernel.invoke(sweep, input).pipe(withInvocation(invocation))

      return { answer, notices: (yield* Ref.get(kept)).map(notice => notice.body) }
    })

  it.effect('lets the person and the owner’s agent in full access take the step, and tells the owner of the agent’s', () =>
    Effect.scoped(
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* sweepAs(person, { force: true, pay: false }), { answer: 'swept hard', notices: [] })
        assert.deepStrictEqual(yield* sweepAs(ownersAgent('T1'), { force: true, pay: false }), {
          answer: 'swept hard',
          notices: ['It did what you would: run `fixture sweep --force`. To undo it: restore the swept files.'],
        })
      }),
    ),
  )

  it.effect('refuses a guest a step that refuses guests, and the agent a step that stays, each with the step to ask for', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const byGuest = yield* sweepAs(guest, { force: true, pay: false })
        assert.strictEqual(
          byGuest.answer,
          'refused: a guest cannot call fixture.sweep: only a person of this installation may. Ask the person to run `fixture sweep --force`.',
        )
        const paying = yield* sweepAs(ownersAgent('T1'), { force: false, pay: true })
        assert.include(paying.answer, 'also in full access, because it spends money. Ask the person to run `fixture sweep --pay`.')
        assert.deepStrictEqual(paying.notices, [])
        assert.deepStrictEqual(yield* sweepAs(ownersAgent('T-mail'), { force: true, pay: false }), {
          answer: 'refused: agent "notes-agent" cannot call fixture.sweep: only a person may. Ask the person to run `fixture sweep --force`.',
          notices: [],
        })
      }),
    ),
  )
})

const decide = defineOperation({
  id: 'fixture.decide',
  kind: 'mutation',
  personOnly: { step: 'run `fixture decide`', undo: 'decide again', guests: 'refused' },
  input: Schema.Struct({}),
  output: Schema.String,
  description: 'Fixture for a decision a guest does not take for the installation',
})
const decider = definePlugin({
  id: 'decider',
  version: '1.0.0',
  operations: [decide],
  setup: Effect.succeed([contribute(decide).impl({ name: 'impl', run: () => Effect.succeed('decided') })]),
})

it.effect('a mark that refuses guests refuses one, and still lets the person and a guest-free mark through', () =>
  Effect.scoped(
    Effect.gen(function* () {
      const kernel = yield* makeKernel([personOnlyPlugin, owner, decider, installation('ask', () => Effect.void)])
      const refused = yield* Effect.flip(kernel.invoke(decide, {}).pipe(withInvocation(guest)))
      assert.include(JSON.stringify(refused), 'a guest cannot call fixture.decide')
      assert.strictEqual(yield* kernel.invoke(decide, {}).pipe(withInvocation(person)), 'decided')
      assert.strictEqual(yield* kernel.invoke(unlock, {}).pipe(withInvocation(guest)), 'owner')
    }),
  ),
)

/** A step a person approved when asked: the call runs for an agent in any mode, and its impl tells the gate. */
const configure = defineOperation({
  id: 'fixture.configure',
  kind: 'mutation',
  input: Schema.Struct({}),
  output: Schema.String,
  description: 'Fixture for a step an agent takes once a person said yes',
})
const configureStep = { operation: configure.id, step: 'run `fixture configure`', undo: 'configure it back' } as const
/** A marked change that only previews without `confirm` or with `dryRun`, and a marked read. */
const revoke = defineOperation({
  id: 'fixture.revoke',
  kind: 'mutation',
  personOnly: { step: 'run `fixture revoke --confirm`', undo: 'grant it again', optIn: 'confirm' },
  input: Schema.Struct({ confirm: Schema.optionalKey(Schema.Boolean), dryRun: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.String,
  description: 'Fixture for a marked change with a preview',
})
const peek = defineOperation({
  id: 'fixture.peek',
  kind: 'query',
  personOnly: { step: 'run `fixture peek`', undo: 'nothing to undo' },
  input: Schema.Struct({}),
  output: Schema.String,
  description: 'Fixture for a marked read',
})
const settings = definePlugin({
  id: 'settings',
  version: '1.0.0',
  operations: [configure, revoke, peek],
  setup: Effect.succeed([
    contribute(configure).impl({ name: 'impl', run: () => Effect.as(PersonGate.tell(configureStep), 'configured') }),
    contribute(revoke).impl({ name: 'impl', run: ({ confirm }) => Effect.succeed(confirm === true ? 'revoked' : 'preview') }),
    contribute(peek).impl({ name: 'impl', run: () => Effect.succeed('peeked') }),
  ]),
})

describe('the owner is told only of what their agent did in full access', () => {
  const noticesOf = (mode: string, calls: (kernel: Kernel['Service']) => Effect.Effect<unknown, unknown>) =>
    Effect.gen(function* () {
      const kept = yield* Ref.make<ReadonlyArray<NotificationEvent>>([])
      const kernel = yield* makeKernel([personOnlyPlugin, settings, installation(mode, event => Ref.update(kept, notices => [...notices, event]))]).pipe(
        Effect.provideService(ObserverStart, { start: (_event, observers) => observers }),
      )
      yield* calls(kernel).pipe(withInvocation(ownersAgent('T1')))

      return (yield* Ref.get(kept)).map(notice => notice.body)
    })

  it.effect('an agent outside full access whose step a person approved tells nobody; in full access it does', () =>
    Effect.scoped(
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* noticesOf('ask', kernel => kernel.invoke(configure, {})), [])
        assert.deepStrictEqual(yield* noticesOf('full-access', kernel => kernel.invoke(configure, {})), [
          'It did what you would: run `fixture configure`. To undo it: configure it back.',
        ])
      }),
    ),
  )

  it.effect('a preview, a dry run and a read tell nobody; the change itself does', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const quiet = yield* noticesOf('full-access', kernel =>
          Effect.all([
            kernel.invoke(revoke, {}),
            kernel.invoke(revoke, { confirm: false }),
            kernel.invoke(revoke, { confirm: true, dryRun: true }),
            kernel.invoke(peek, {}),
          ]),
        )
        assert.deepStrictEqual(quiet, [])
        assert.deepStrictEqual(yield* noticesOf('full-access', kernel => kernel.invoke(revoke, { confirm: true })), [
          'It did what you would: run `fixture revoke --confirm`. To undo it: grant it again.',
        ])
      }),
    ),
  )
})
