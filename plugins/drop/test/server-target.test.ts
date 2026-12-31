import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant, type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Ref, Schema } from 'effect'
import { DropFailure, dropList, dropOpen, dropSend, dropTargets } from '../src/contracts.ts'
import { dropKernel, dropServices, root, rowsIn } from './harness.ts'

/**
 * A `server` target: one of the owner's own machines, paired with `notre servers add`. Drop hands the send to
 * `web.serverInvoke` as `drop.send { target: { kind: 'self' } }` there, so it lands in the owner's inbox on that machine.
 * The fixture plays paired-servers: it lists one machine and answers `drop.send` there by calling this same kernel as the
 * owner, which is what the far side's server does with the paired token. The two-installation proof is drop's system test.
 */
const send = (kernel: KernelShape, who: Invocation, input: typeof dropSend.input.Type) => kernel.invoke(dropSend, input).pipe(withInvocation(who))

const decodeFailure = Schema.decodeUnknownOption(DropFailure)

const refusalOf = <A>(effect: Effect.Effect<A, unknown>) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(effect)
    const decoded = decodeFailure(failure)

    return decoded._tag === 'Some' ? decoded.value : yield* Effect.die(`expected a DropFailure, got ${String(failure)}`)
  })

/**
 * paired-servers' two operations as drop reaches them, by id and encoded shape only: paired-servers' own tests prove its
 * side, and a drop test may not import a package that sits above drop.
 */
class WebServerFailure extends Schema.TaggedError<WebServerFailure>()('WebServerFailure', { message: Schema.String, hint: Schema.String }) {}

const webServers = defineOperation({
  id: 'web.servers',
  kind: 'query',
  description: 'The paired servers (fixture).',
  input: Schema.Struct({}),
  output: Schema.Struct({
    servers: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String, status: Schema.String, lastSeenAt: Schema.NullOr(Schema.Number) })),
  }),
  error: WebServerFailure,
})

const webServerInvoke = defineOperation({
  id: 'web.serverInvoke',
  kind: 'mutation',
  description: 'Call one operation on a paired server (fixture).',
  input: Schema.Struct({ server: Schema.String, operation: Schema.String, input: Schema.Json }),
  output: Schema.Json,
  error: WebServerFailure,
})

type Forwarded = typeof webServerInvoke.input.Type

/** paired-servers as the fixture: `box-b` online, `box-c` offline; a call to `box-c` fails as an unreachable machine does. */
const pairedServers = (forwarded: Ref.Ref<ReadonlyArray<Forwarded>>) =>
  definePlugin({
    id: 'paired-servers',
    version: '1.0.0',
    operations: [webServers, webServerInvoke],
    setup: Effect.succeed([
      contribute(webServers).impl({
        name: 'fixture',
        run: () =>
          Effect.succeed({
            servers: [
              { name: 'box-b', url: 'http://box-b:7340', status: 'online', lastSeenAt: 1 },
              { name: 'box-c', url: 'http://box-c:7340', status: 'offline', lastSeenAt: null },
            ],
          }),
      }),
      contribute(webServerInvoke).impl({
        name: 'fixture',
        run: input =>
          Effect.gen(function* () {
            yield* Ref.update(forwarded, all => [...all, input])
            if (input.server !== 'box-b')
              return yield* new WebServerFailure({ message: `${input.server} is offline`, hint: `Start \`notre serve\` on ${input.server}, then retry.` })
            const kernel = yield* Kernel
            return yield* kernel.invokeEncoded(input.operation, input.input).pipe(
              withInvocation(root),
              Effect.mapError(error => new WebServerFailure({ message: `box-b refused: ${String(error)}`, hint: 'retry' })),
            )
          }),
      }),
    ]),
  })

/** A paired phone or a token: a grant from a server, so not the owner's own call. */
const asGranted = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, CallerGrant, new Set(['drop.send', 'drop.targets']))

describe('drop › the owner’s own machines', () => {
  it.effect('targets list the paired machines first, with whether each answers, and only for the owner', () =>
    Effect.gen(function* () {
      const forwarded = yield* Ref.make<ReadonlyArray<Forwarded>>([])
      const kernel = yield* dropKernel({ extra: [pairedServers(forwarded)] })
      const listed = yield* kernel.invoke(dropTargets, {}).pipe(withInvocation(root))
      assert.deepStrictEqual(
        listed.targets.slice(0, 2).map(candidate => [candidate.label, candidate.target, candidate.online, candidate.secretCapable]),
        [
          ['box-b', { kind: 'server', server: 'box-b' }, true, false],
          ['box-c', { kind: 'server', server: 'box-c' }, false, false],
        ],
      )
      const granted = yield* asGranted(kernel.invoke(dropTargets, {}).pipe(withInvocation(root)))
      assert.notInclude(JSON.stringify(granted.targets), 'box-b', 'a paired device is not offered the owner’s machines')
    }).pipe(Effect.provide(dropServices())),
  )

  it.effect('a text sent to a machine lands in the owner’s inbox there, and the sent row keeps no text', () =>
    Effect.gen(function* () {
      const forwarded = yield* Ref.make<ReadonlyArray<Forwarded>>([])
      const kernel = yield* dropKernel({ extra: [pairedServers(forwarded)] })
      const sent = yield* send(kernel, root, { target: { kind: 'server', server: 'box-b' }, payload: { kind: 'text', text: 'ABCD-EFGH' }, note: 'the code' })
      assert.deepInclude(sent.drop, { from: 'root', to: 'server:box-b', kind: 'text', status: 'delivered', note: 'the code' })
      const calls = yield* Ref.get(forwarded)
      assert.lengthOf(calls, 1)
      assert.deepInclude(calls[0], { server: 'box-b', operation: 'drop.send' })
      assert.notProperty(calls[0]?.input, 'id', 'the far side names its own drop, so a machine paired to itself still works')
      assert.deepInclude(calls[0]?.input, { target: { kind: 'self' }, payload: { kind: 'text', text: 'ABCD-EFGH' }, note: 'the code' })

      // The far side: addressed to the owner, opened as text.
      const inbox = yield* kernel.invoke(dropList, { box: 'inbox' }).pipe(withInvocation(root))
      assert.deepStrictEqual(
        inbox.drops.map(drop => [drop.to, drop.status, drop.note]),
        [['root', 'delivered', 'the code']],
      )
      const received = inbox.drops[0]?.id ?? ''
      assert.notStrictEqual(received, sent.drop.id)
      const opened = yield* kernel.invoke(dropOpen, { id: received }).pipe(withInvocation(root))
      assert.deepStrictEqual(opened.payload, { kind: 'text', text: 'ABCD-EFGH' })
      const rows = yield* rowsIn('drops')
      const senderRow = JSON.stringify(rows.filter(row => JSON.stringify(row).includes('server:box-b')))
      assert.include(senderRow, 'server:box-b')
      assert.notInclude(senderRow, 'ABCD-EFGH', 'the sending machine keeps metadata only')
    }).pipe(Effect.provide(dropServices())),
  )

  it.effect('a secret to a machine is refused before anything is sent', () =>
    Effect.gen(function* () {
      const forwarded = yield* Ref.make<ReadonlyArray<Forwarded>>([])
      const kernel = yield* dropKernel({ extra: [pairedServers(forwarded)] })
      const failure = yield* refusalOf(send(kernel, root, { target: { kind: 'server', server: 'box-b' }, payload: { kind: 'secret', ref: 'secret:API_KEY' } }))
      assert.strictEqual(failure.reason, 'invalid')
      assert.include(failure.hint, 'text')
      assert.deepStrictEqual(yield* Ref.get(forwarded), [])
      assert.lengthOf(yield* rowsIn('drops'), 0)
    }).pipe(Effect.provide(dropServices())),
  )

  it.effect('a machine that does not answer fails `unreachable` with its own next step, and nothing is stored', () =>
    Effect.gen(function* () {
      const forwarded = yield* Ref.make<ReadonlyArray<Forwarded>>([])
      const kernel = yield* dropKernel({ extra: [pairedServers(forwarded)] })
      const failure = yield* refusalOf(send(kernel, root, { target: { kind: 'server', server: 'box-c' }, payload: { kind: 'text', text: 'hello' } }))
      assert.strictEqual(failure.reason, 'unreachable')
      assert.strictEqual(failure.message, 'box-c is offline')
      assert.include(failure.hint, 'notre serve')
      assert.lengthOf(yield* rowsIn('drops'), 0)
    }).pipe(Effect.provide(dropServices())),
  )

  it.effect('without paired-servers no machine is listed, and a send names the plugin to enable', () =>
    Effect.gen(function* () {
      const kernel = yield* dropKernel()
      const listed = yield* kernel.invoke(dropTargets, {}).pipe(withInvocation(root))
      assert.notInclude(JSON.stringify(listed.targets), '"server"')
      const failure = yield* refusalOf(send(kernel, root, { target: { kind: 'server', server: 'box-b' }, payload: { kind: 'text', text: 'hello' } }))
      assert.strictEqual(failure.reason, 'invalid')
      assert.include(failure.hint, 'notre plugins enable paired-servers')
    }).pipe(Effect.provide(dropServices())),
  )

  it.effect('a paired device may drop neither to the owner’s machines nor into the owner’s own inbox', () =>
    Effect.gen(function* () {
      const forwarded = yield* Ref.make<ReadonlyArray<Forwarded>>([])
      const kernel = yield* dropKernel({ extra: [pairedServers(forwarded)] })
      const toMachine = yield* refusalOf(asGranted(send(kernel, root, { target: { kind: 'server', server: 'box-b' }, payload: { kind: 'text', text: 'x' } })))
      assert.strictEqual(toMachine.reason, 'forbidden')
      const toSelf = yield* refusalOf(asGranted(send(kernel, root, { target: { kind: 'self' }, payload: { kind: 'text', text: 'x' } })))
      assert.strictEqual(toSelf.reason, 'forbidden')
      assert.deepStrictEqual(yield* Ref.get(forwarded), [])
      assert.lengthOf(yield* rowsIn('drops'), 0)
    }).pipe(Effect.provide(dropServices())),
  )
})
