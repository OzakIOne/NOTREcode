import { assert, describe, it } from '@effect/vitest'
import { type SwarmPacket, SwarmPlan, SwarmRefused, swarmPlan } from '../src/index.ts'

/** A task with the fields a scenario does not vary filled in. */
const task = (key: string, own: ReadonlyArray<string>, extra: Partial<SwarmPacket['tasks'][number]> = {}): SwarmPacket['tasks'][number] => ({
  key,
  prompt: `Do the work of task ${key}, and prove it with the focused checks it names.`,
  own,
  ...extra,
})

/** The Schema's tuple: a packet always holds at least one task, so a scenario passes a list and this names the first. */
const tasksOf = (tasks: ReadonlyArray<SwarmPacket['tasks'][number]>): SwarmPacket['tasks'] => {
  const [first, ...rest] = tasks
  if (first === undefined) throw new Error('a packet needs at least one task')
  return [first, ...rest]
}

/** A packet on one landing: the base is a full commit, the tasks and the spec are what varies. */
const packet = (tasks: ReadonlyArray<SwarmPacket['tasks'][number]>, extra: Partial<SwarmPacket> = {}): SwarmPacket => ({
  version: 1,
  repository: '/repo',
  landing: 'swarm/demo',
  base: '8d728f5c65590965891c071f3d399f440282c0ee',
  spec: 'The repository context every task shares, once.',
  tasks: tasksOf(tasks),
  ...extra,
})

const disjoint = [task('one', ['plugins/plans/src/orders.ts']), task('two', ['plugins/fleet/src/worker.ts'])]

const refusalOfPacket = (input: SwarmPacket, maxAgents = 15): SwarmRefused => {
  const refusal = SwarmPlan.refusalOf(input, maxAgents)
  if (!(refusal instanceof SwarmRefused)) throw new Error(`expected a refusal, got ${String(refusal)}`)
  return refusal
}

describe('a swarm packet plan', () => {
  it('is a query that spends nothing', () => {
    assert.strictEqual(swarmPlan.kind, 'query')
    assert.strictEqual(swarmPlan.id, 'swarm.plan')
  })

  it('puts independent tasks in the first layer and their dependents in the next', () => {
    const planned = SwarmPlan.plannedOf(packet([task('one', ['a.ts']), task('two', ['b.ts']), task('three', ['c.ts'], { dependsOn: ['one', 'two'] })]))
    assert.deepStrictEqual(planned.layers, [['one', 'two'], ['three']])
    assert.deepStrictEqual(planned.startOrder, ['one', 'two', 'three'])
  })

  it('appends the join to the start order, after every task', () => {
    const planned = SwarmPlan.plannedOf(packet(disjoint, { join: { prompt: 'Assemble the answers into one candidate.', own: ['README.md'] } }))
    assert.deepStrictEqual(planned.startOrder, ['one', 'two', 'join'])
  })

  it('estimates one shared prefix plus a suffix per task', () => {
    const planned = SwarmPlan.plannedOf(packet(disjoint))
    const prefix = Math.ceil(packet(disjoint).spec.length / 4)
    assert.strictEqual(planned.estimate.prefixTokens, prefix)
    assert.strictEqual(planned.estimate.firstCallInputTokens, prefix + (planned.estimate.tasks.at(0)?.tokens ?? 0))
    assert.isAbove(planned.estimate.totalInputTokens, planned.estimate.firstCallInputTokens)
  })

  it('refuses a cycle, naming the tasks that wait for each other', () => {
    const refused = refusalOfPacket(packet([task('one', ['a.ts'], { dependsOn: ['two'] }), task('two', ['b.ts'], { dependsOn: ['one'] })]))
    assert.include(refused.message, 'one → two → one')
    assert.isAbove(refused.hint.length, 0)
  })

  it('refuses two tasks that share a key', () => {
    const refused = refusalOfPacket(packet([task('one', ['a.ts']), task('one', ['b.ts'])]))
    assert.include(refused.message, 'share the key one')
  })

  it('refuses a dependency that is not a task of the packet', () => {
    const refused = refusalOfPacket(packet([task('one', ['a.ts'], { dependsOn: ['ghost'] })]))
    assert.include(refused.message, 'ghost')
  })

  it('refuses two tasks that own one file', () => {
    const refused = refusalOfPacket(packet([task('one', ['src/a.ts']), task('two', ['src/a.ts'])]))
    assert.include(refused.message, 'both own src/a.ts')
  })

  it('refuses a file nested in another task’s path, and two paths that differ only by case', () => {
    assert.include(refusalOfPacket(packet([task('one', ['src']), task('two', ['src/a.ts'])])).message, 'overlap')
    assert.include(refusalOfPacket(packet([task('one', ['Src/a.ts']), task('two', ['src/a.ts'])])).message, 'only by case')
  })

  it('refuses a task that owns no file, with the noun a person reads', () => {
    const refused = refusalOfPacket(packet([task('empty', [])]))
    assert.include(refused.message, 'task empty owns no file')
  })

  it('refuses a glob, a directory and a traversal path', () => {
    assert.include(refusalOfPacket(packet([task('glob', ['src/*.ts'])])).message, 'glob')
    assert.include(refusalOfPacket(packet([task('dir', ['src/'])])).message, 'directory')
    assert.include(refusalOfPacket(packet([task('up', ['../x.ts'])])).message, 'traversal')
  })

  it('refuses a writing join whose own path is not exact', () => {
    const refused = refusalOfPacket(packet(disjoint, { join: { prompt: 'Assemble the candidate.', own: ['src/*.ts'] } }))
    assert.include(refused.message, 'glob')
  })

  it('refuses more tasks than maxAgents, naming the cap and the ceiling', () => {
    const six = Array.from({ length: 6 }, (_, index) => task(`task-${index}`, [`src/f${index}.ts`]))
    assert.include(refusalOfPacket(packet(six), 5).message, 'at most 5')
    const sixteen = Array.from({ length: 16 }, (_, index) => task(`task-${index}`, [`src/f${index}.ts`]))
    const refused = refusalOfPacket(packet(sixteen), 15)
    assert.include(refused.message, 'at most 15')
    assert.include(refused.hint, '15')
  })

  it('digests the repository, the landing and the expected commit, not only the words', () => {
    const first = SwarmPlan.canonicalPacketOf(packet(disjoint))
    const moved = SwarmPlan.canonicalPacketOf(packet(disjoint, { base: '190c0f2886260000000000000000000000000000' }))
    assert.notStrictEqual(JSON.stringify(first), JSON.stringify(moved))
    assert.strictEqual(first.repository, '/repo')
    assert.strictEqual(first.landing, 'swarm/demo')
    assert.strictEqual(JSON.stringify(first).includes(first.base), true)
  })

  it('keeps the canonical packet stable when ownership and dependencies are typed in another order', () => {
    const one = SwarmPlan.canonicalPacketOf(
      packet([task('one', ['b.ts', 'a.ts'], { dependsOn: ['two', 'three'] }), task('two', ['c.ts']), task('three', ['d.ts'])]),
    )
    const other = SwarmPlan.canonicalPacketOf(
      packet([task('one', ['a.ts', 'b.ts'], { dependsOn: ['three', 'two'] }), task('two', ['c.ts']), task('three', ['d.ts'])]),
    )
    assert.deepStrictEqual(one, other)
  })
})
