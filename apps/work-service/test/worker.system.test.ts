import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeWorkService } from '@notrecode/work-service-contract/client'
import { Clock, Console, Effect, FileSystem, Layer, Path, Redacted, type Scope } from 'effect'
import { FetchHttpClient, type HttpClient } from 'effect/http'
import { unstable_startWorker } from 'wrangler'

/** The Worker and its Durable Object in local workerd, driven by the contract's own client, with invented items only. */

const setupCode = 'invented-setup-code'
const day = 86_400_000

const startWorker = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-work-service-' })
  const main = yield* path.fromFileUrl(new URL('clock-worker.ts', import.meta.url))
  const config = path.join(directory, 'wrangler.json')
  yield* fs.writeFileString(
    config,
    JSON.stringify({
      name: 'notrecode-work-service-test',
      main,
      compatibility_date: '2026-11-01',
      durable_objects: { bindings: [{ name: 'WORK', class_name: 'ClockedWorkServiceObject' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['ClockedWorkServiceObject'] }],
      vars: { SETUP_CODE: setupCode, WORKSPACE: 'invented' },
    }),
  )
  const worker = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const started = await unstable_startWorker({
        config,
        dev: { server: { port: 0 }, inspector: false, persist: path.join(directory, 'state'), logLevel: 'warn', watch: false, generateTypes: false },
      })
      await started.ready
      return started
    }),
    started => Effect.promise(() => started.dispose()),
  )
  const root = yield* Effect.promise(() => worker.url)
  const url = new URL('/workspaces/invented', root).toString()
  const guest = yield* makeWorkService({ url })
  const join = (invitation: string) =>
    Effect.gen(function* () {
      const joined = yield* guest.send({ _tag: 'Join', invitation })

      return yield* makeWorkService({ url, token: Redacted.make(joined.token) })
    })
  const maintainer = yield* join(setupCode)
  const invite = (name: string, role: 'maintainer' | 'contributor' = 'contributor') =>
    Effect.gen(function* () {
      const invited = yield* maintainer.send({ _tag: 'Invite', name, role })

      return invited._tag === 'Invited' ? invited.invitation : assert.fail(`not invited: ${invited.reason}`)
    })

  return {
    url,
    guest,
    join,
    maintainer,
    invite,
    member: (name: string) => Effect.flatMap(invite(name), join),
    pass: (millis: number) => Effect.promise(() => fetch(new URL(`/clock?ahead=${String(millis)}`, root))),
  }
})

const run = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient | FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)))

const invented = (count: number, text = 'Invented text. ') =>
  Array.from({ length: count }, (_, index) => ({
    id: `test${String(index).padStart(4, '0')}`,
    title: `Invented task ${String(index)}`,
    text: text.repeat(30),
  }))
const item = 'test0000'

type Service = Effect.Success<ReturnType<typeof makeWorkService>>
const take = (who: Service, operation: string) => who.send({ _tag: 'Take', item, operation })
const taken = (who: Service, operation: string) =>
  Effect.map(take(who, operation), answer =>
    answer._tag === 'Granted' ? { item, epoch: answer.epoch, number: answer.claim.number } : assert.fail(`not granted: ${answer._tag}`),
  )
const listed = (who: Service) => Effect.map(who.list(), answer => (answer._tag === 'List' ? answer : assert.fail('no list')))
const ended = { _tag: 'Refused', reason: 'claim-ended' } as const

/** Processor time the workerd of this test used so far, in ms, from Linux's own count (10 ms steps); else undefined. */
const workerdMillis = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists('/proc/self/stat'))) return undefined
  const stat = (pid: string) =>
    fs.readFileString(`/proc/${pid}/stat`).pipe(
      Effect.map(line => ({ pid, name: line.slice(line.indexOf('(') + 1, line.lastIndexOf(')')), rest: line.slice(line.lastIndexOf(')') + 2).split(' ') })),
      Effect.orElseSucceed(() => undefined),
    )
  const self = (yield* fs.readFileString('/proc/self/stat')).split(' ')[0]
  const all = yield* Effect.forEach(
    (yield* fs.readDirectory('/proc')).filter(name => /^\d+$/u.test(name)),
    stat,
    { concurrency: 32 },
  )
  const mine = all.flatMap(each => (each !== undefined && each.name === 'workerd' && each.rest[1] === self ? [each.rest] : []))

  return mine.length === 0 ? undefined : mine.reduce((sum, rest) => sum + 10 * (Number(rest[11]) + Number(rest[12])), 0)
})

describe('shared work service in workerd', () => {
  it.live(
    'one of two people who take at once gets the item, and an ended claim can write nothing more',
    () =>
      run(
        Effect.gen(function* () {
          const service = yield* startWorker
          const ann = yield* service.member('ann')
          const bob = yield* service.member('bob')
          assert.deepStrictEqual(yield* service.maintainer.send({ _tag: 'Publish', replaces: 0, items: invented(3) }), {
            _tag: 'Published',
            version: 1,
          })
          assert.deepStrictEqual(yield* service.maintainer.send({ _tag: 'Publish', replaces: 0, items: [] }), { _tag: 'Moved', version: 1 })

          const both = yield* Effect.all([take(ann, 'ann-take-1'), take(bob, 'bob-take-1')], { concurrency: 'unbounded' })
          assert.deepStrictEqual(both.map(answer => answer._tag).sort(), ['Granted', 'Held'])
          const annWon = both[0]._tag === 'Granted'
          const [first, second] = annWon ? [ann, bob] : [bob, ann]
          const operation = annWon ? 'ann-take-1' : 'bob-take-1'
          const old = yield* taken(first, operation)
          assert.strictEqual(old.number, 1, 'the same operation again answers the same claim')
          assert.strictEqual((yield* take(first, 'another-take'))._tag, 'Held', 'also for the person who holds it')

          const before = yield* listed(second)
          assert.deepStrictEqual(yield* second.list(before.tag), { _tag: 'Unchanged' })
          yield* service.pass(7 * day)
          assert.isNull((yield* listed(second)).items[0]?.claim)
          assert.deepStrictEqual(yield* first.send({ _tag: 'Extend', ...old }), ended)

          const next = yield* taken(second, 'second-take')
          assert.strictEqual(next.number, 2)
          for (const attempt of [
            first.send({ _tag: 'HandIn', ...old, pullRequest: 7 }),
            first.send({ _tag: 'GiveBack', ...old }),
            first.send({ _tag: 'HandIn', ...next, pullRequest: 7 }),
            first.send({ _tag: 'GiveBack', ...next }),
            second.send({ _tag: 'GiveBack', ...next, epoch: 'before-a-restore' }),
          ])
            assert.deepStrictEqual(yield* attempt, ended)
          assert.deepStrictEqual(yield* second.send({ _tag: 'GiveBack', ...next }), { _tag: 'GivenBack' })
          assert.deepStrictEqual(yield* take(second, 'second-take'), ended, 'a late retry does not take it again')
        }),
      ),
    60_000,
  )

  it.live(
    'a hand-in waits 14 days for the maintainer, then the item is free and names the pull request',
    () =>
      run(
        Effect.gen(function* () {
          const service = yield* startWorker
          const ann = yield* service.member('ann')
          yield* service.maintainer.send({ _tag: 'Publish', replaces: 0, items: invented(1) })
          const claim = yield* taken(ann, 'ann-take-1')
          const handIn = ann.send({ _tag: 'HandIn', ...claim, pullRequest: 12 })
          const first = yield* handIn
          yield* service.pass(8 * day)
          assert.deepStrictEqual(yield* handIn, first, 'a retry does not move the deadline')
          assert.deepStrictEqual(yield* ann.send({ _tag: 'Extend', ...claim }), ended, 'only the maintainer extends it')
          assert.strictEqual((yield* service.maintainer.send({ _tag: 'Extend', ...claim }))._tag, 'Granted')
          yield* service.pass(13 * day)
          assert.strictEqual((yield* listed(ann)).items[0]?.claim?.state, 'handed-in')
          yield* service.pass(day)
          const free = (yield* listed(ann)).items[0]
          assert.deepStrictEqual([free?.claim, free?.pullRequest], [null, 12])

          assert.deepStrictEqual(yield* service.maintainer.send({ _tag: 'PublishDone', replaces: 1, ids: [item] }), {
            _tag: 'Published',
            version: 2,
          })
          assert.deepStrictEqual(yield* take(ann, 'ann-take-2'), { _tag: 'Refused', reason: 'done' })
          yield* service.maintainer.send({ _tag: 'PublishDone', replaces: 2, ids: [] })
          assert.strictEqual((yield* take(ann, 'ann-take-3'))._tag, 'Granted', 'a revert opens it again')
        }),
      ),
    60_000,
  )

  it.live(
    'a removed person loses every computer, claim and open invitation at once',
    () =>
      run(
        Effect.gen(function* () {
          const service = yield* startWorker
          yield* service.maintainer.send({ _tag: 'Publish', replaces: 0, items: invented(1) })
          const status = <A, E extends { readonly status?: number }, R>(ask: Effect.Effect<A, E, R>) => Effect.map(Effect.flip(ask), error => error.status)
          const invitation = yield* service.invite('ann')
          const ann = yield* service.join(invitation)
          assert.strictEqual(yield* status(service.join(invitation)), 401, 'an invitation works once')
          assert.strictEqual(yield* status(service.join(setupCode)), 401, 'the setup code ends with the first person')
          assert.strictEqual(yield* status(ann.send({ _tag: 'Invite', name: 'eve', role: 'maintainer' })), 403)
          assert.strictEqual(yield* status(ann.send({ _tag: 'Publish', replaces: 1, items: [] })), 403)
          assert.strictEqual(yield* status(service.guest.list()), 401)

          const laptop = yield* service.member('ann')
          const claim = yield* taken(ann, 'ann-take-1')
          assert.strictEqual((yield* laptop.send({ _tag: 'Extend', ...claim }))._tag, 'Granted', 'a person’s second computer writes too')
          const open = yield* service.invite('ann')
          const second = yield* Effect.flatMap(service.invite('second', 'maintainer'), service.join)
          assert.deepStrictEqual(yield* service.maintainer.send({ _tag: 'Remove', name: 'ann' }), { _tag: 'Removed', claimsEnded: 1 })
          assert.deepStrictEqual(
            yield* Effect.all([status(ann.list()), status(laptop.list()), status(service.join(open)), status(laptop.send({ _tag: 'Extend', ...claim }))]),
            [401, 401, 401, 401],
          )
          assert.isNull((yield* listed(second)).items[0]?.claim)

          const late = yield* service.invite('late')
          yield* service.pass(7 * day)
          assert.strictEqual(yield* status(service.join(late)), 401, 'an invitation ends after 7 days')
          const byRemoved = yield* service.invite('eve')
          assert.strictEqual((yield* second.send({ _tag: 'Remove', name: 'maintainer' }))._tag, 'Removed')
          assert.strictEqual(yield* status(service.join(byRemoved)), 401, 'what a removed maintainer sent out ends too')
          assert.deepStrictEqual(yield* second.send({ _tag: 'Remove', name: 'second' }), { _tag: 'Refused', reason: 'last-maintainer' })
        }),
      ),
    60_000,
  )

  it.live(
    'refuses another protocol, another workspace and a computer that asks too often',
    () =>
      run(
        Effect.gen(function* () {
          const service = yield* startWorker
          const plain = (url: string, protocol: string) =>
            Effect.promise(() => fetch(url, { headers: { 'work-protocol': protocol } }).then(response => response.status))
          assert.strictEqual(yield* plain(`${service.url}/list`, '0'), 426)
          assert.strictEqual(yield* plain(`${service.url}-other/list`, '1'), 404)
          const ann = yield* service.member('ann')
          const asked = yield* Effect.forEach(Array.from({ length: 260 }), () => Effect.result(ann.list('none')), { concurrency: 20 })
          assert.isTrue(asked.some(answer => answer._tag === 'Failure' && answer.failure.status === 429))
          assert.strictEqual((yield* service.maintainer.list())._tag, 'List', 'the others go on')
        }),
      ),
    60_000,
  )

  it.live(
    'takes a list of 321 items in one request and prints what it cost',
    () =>
      run(
        Effect.gen(function* () {
          const service = yield* startWorker
          const publish = (replaces: number, items: ReturnType<typeof invented>) => service.maintainer.send({ _tag: 'Publish', replaces, items })
          const measure = <E, R>(what: string, times: number, each: (round: number) => Effect.Effect<unknown, E, R>) =>
            Effect.gen(function* () {
              const [cpu, wall] = [yield* workerdMillis, yield* Clock.currentTimeMillis]
              for (let round = 0; round < times; round += 1) yield* each(round)
              const [cpuAfter, wallAfter] = [yield* workerdMillis, yield* Clock.currentTimeMillis]
              const used = cpu === undefined || cpuAfter === undefined ? 'unknown' : `${((cpuAfter - cpu) / times).toFixed(1)} ms`
              yield* Console.log(`work-service cost: ${what}: ${used} processor, ${((wallAfter - wall) / times).toFixed(1)} ms wall, mean of ${String(times)}`)
            })
          const lists = [invented(321), invented(321, 'Another text. ')] as const
          yield* measure('first publish of 321', 1, () => publish(0, lists[0]))
          assert.strictEqual((yield* listed(service.maintainer)).items.length, 321)
          assert.deepStrictEqual(yield* publish(1, lists[0]), { _tag: 'Published', version: 1 }, 'the same list again changes nothing')
          yield* measure('publish with all 321 changed', 30, round => publish(round + 1, lists[round % 2 === 0 ? 1 : 0]))
          // Another token is another count of requests per minute.
          const reader = yield* service.member('reader')
          yield* measure('publish with nothing changed', 30, () => publish(31, lists[0]))
          yield* measure('whole list', 30, () => reader.list())
          const { tag } = yield* listed(reader)
          yield* measure('unchanged list', 30, () => reader.list(tag))
          // Stays in the Worker, so the rest of the lines above is the object's share.
          yield* measure('request the Worker answers alone', 30, () =>
            Effect.promise(() => fetch(`${service.url}-other/list`).then(response => response.text())),
          )
        }),
      ),
    60_000,
  )
})
