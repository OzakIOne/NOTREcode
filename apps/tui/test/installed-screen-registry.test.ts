import { assert, it } from '@effect/vitest'
import type { ContributedScreen } from '@notrecode/cli-plugin/tui'
import { contributedScreens } from '../src/app/screens.gen.ts'
import { ScreenRegistry, type ScreenPlace } from '../src/app/screens/index.ts'

// X3b starts here once X5 supplies a resolved manifest row. This exercises the registry, not installation or module resolution.
it('lists a contributed thread screen lazily and requires both reads on a chosen server', async () => {
  let loads = 0
  const screen: ContributedScreen = {
    screen: 'fixture-tickets',
    slash: 'tickets',
    title: 'Tickets',
    needsThread: true,
    operations: ['fixture.list', 'fixture.labels'],
    load: () => {
      loads++
      return Promise.resolve({
        id: screen.screen,
        title: screen.title,
        slash: screen.slash,
        load: { operation: 'fixture.list', input: ({ thread }) => ({ thread }) },
        also: { operation: 'fixture.labels', input: () => ({}) },
        rows: () => [],
        actions: [],
      })
    },
  }
  const listed = (place: ScreenPlace) => ScreenRegistry.entries(place).filter(entry => entry.id === screen.screen)
  const daemon = { channel: 'remote', place: 'local', selected: 'thread-1', tools: null } as const
  const remote = { ...daemon, place: 'remote' } as const
  const tools = screen.operations.map(operation => ({ operation }))
  const bundled = ScreenRegistry.entries(daemon)
  assert.isUndefined(ScreenRegistry.loader(screen.screen))

  // The registry has no registration hook. Keep the extra row visible only during synchronous lookups.
  // SAFETY: the generated table is only read here as a list of ContributedScreen rows; the cast lets this test push one fixture row, which the finally block removes before any other read.
  const table = contributedScreens as ContributedScreen[]
  const index = table.length
  table.push(screen)
  let load
  try {
    assert.deepStrictEqual(listed({ ...daemon, selected: null }), [])
    const entries = ScreenRegistry.entries(daemon)
    assert.deepStrictEqual(
      entries.map(entry => entry.id),
      [...bundled.map(entry => entry.id), screen.screen],
    )
    assert.deepStrictEqual(listed(remote), [])
    for (const tool of tools) assert.deepStrictEqual(listed({ ...remote, tools: [tool] }), [])
    assert.deepStrictEqual(listed({ ...remote, tools, selected: null }), [])
    assert.deepStrictEqual(
      listed({ ...remote, tools }).map(({ title, slash, operation }) => ({ title, slash, operation })),
      [{ title: 'Tickets', slash: 'tickets', operation: 'fixture.list' }],
    )
    load = ScreenRegistry.loader(screen.screen)
    assert.strictEqual(load, screen.load)
    assert.isUndefined(ScreenRegistry.of(screen.screen))
    assert.strictEqual(loads, 0)
  } finally {
    table.splice(index, 1)
  }
  assert.isUndefined(ScreenRegistry.loader(screen.screen))
  assert.isDefined(load)
  const spec = await load()
  assert.strictEqual(loads, 1)
  assert.strictEqual(spec.id, screen.screen)
  assert.deepStrictEqual(spec.load.input({ thread: 'thread-1', query: '' }), { thread: 'thread-1' })
})
