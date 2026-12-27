import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit, Fiber, FileSystem, Path, PubSub } from 'effect'
import { pluginsRevert } from '../src/index.ts'
import { born, greet } from './fixtures.ts'
import { expectTag, platform, untilOutcome, workspace } from './workspace.ts'

/** A plugin that answers `demo.greet` or `demo.born` from the `value` a helper file exports. */
const reader = (options: { readonly id: string; readonly answers: 'greet' | 'born'; readonly helper: string; readonly note?: string }) => `
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { ${options.answers} } from '../../../test/fixtures.ts'
import { value } from '${options.helper}'
// ${options.note ?? ''}
export default definePlugin({
  id: '${options.id}',
  version: '1.0.0',
  setup: Effect.sync(() => {
    if (value === ${options.answers === 'born' ? '-1' : '-2'}) throw new Error('${options.id} refuses ' + value)
    return [contribute(${options.answers}).impl({ name: '${options.id}', run: () => Effect.sync(() => {
      if (value === ${options.answers === 'greet' ? '13' : '-3'}) throw new Error('${options.id} breaks on ' + value)
      return ${options.answers === 'greet' ? 'String(value)' : 'value'}
    }) })]
  }),
})
`

/** Two plugins of one source on `./shared.ts`, whose value `save` writes. */
const twoOnOneHelper = Effect.gen(function* () {
  const ws = yield* workspace
  const fs = yield* FileSystem.FileSystem
  const save = (value: number) => fs.writeFileString(ws.fileOf('installation', 'shared.ts'), `export const value = ${value}\n`)
  const plugin = (name: 'greeter' | 'counter', note?: string) =>
    fs.writeFileString(
      ws.fileOf('installation', `${name}.plugin.ts`),
      reader({ id: name, answers: name === 'greeter' ? 'greet' : 'born', helper: './shared.ts', ...(note === undefined ? {} : { note }) }),
    )
  yield* save(1)
  yield* plugin('greeter')
  yield* plugin('counter')

  return { ws, fs, save, plugin }
})

describe.concurrent('a helper file two plugins import', () => {
  it.live('one save reloads both in one generation', () =>
    Effect.gen(function* () {
      const { ws, save } = yield* twoOnOneHelper
      const { kernel, host } = yield* ws.boot({ imports: 'closure' })
      const first = yield* expectTag(yield* host.reload, 'Reloaded')
      const outcomes = yield* host.subscribe
      const watcher = yield* Effect.forkChild(host.watch)
      const both = yield* expectTag(yield* untilOutcome(save(2), outcomes), 'Reloaded')
      assert.deepStrictEqual(both.changes.changed, ['counter', 'greeter'])
      assert.strictEqual(both.generation, first.generation + 1, 'one swap, not one per plugin')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['2', 2])
      yield* Fiber.interrupt(watcher)
    }).pipe(Effect.provide(platform)),
  )

  it.live('when one of them does not load with it, both stay on the version that serves', () =>
    Effect.gen(function* () {
      const { ws, save } = yield* twoOnOneHelper
      const { kernel, host } = yield* ws.boot({ imports: 'closure' })
      const first = yield* expectTag(yield* host.reload, 'Reloaded')
      yield* save(-1)
      const kept = yield* expectTag(yield* host.reload, 'Kept')
      assert.strictEqual(kept.generation, first.generation)
      assert.include(kept.reason, 'counter.plugin.ts')
      assert.include(kept.reason, 'shared.ts', 'the message names the file that was saved')
      assert.include(kept.reason, 'greeter.plugin.ts', 'and the plugin that waits because of it')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['1', 1])
    }).pipe(Effect.provide(platform)),
  )

  it.live('a helper outside every plugin directory reloads the plugins of two directories in one generation', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const shared = path.join(path.dirname(path.dirname(ws.fileOf('installation', 'x'))), 'shared')
      yield* fs.makeDirectory(shared, { recursive: true })
      const save = (value: number) => fs.writeFileString(path.join(shared, 'value.ts'), `export const value = ${value}\n`)
      yield* save(1)
      yield* fs.writeFileString(ws.fileOf('installation', 'greeter.plugin.ts'), reader({ id: 'greeter', answers: 'greet', helper: '../shared/value.ts' }))
      yield* fs.writeFileString(ws.fileOf('project', 'counter.plugin.ts'), reader({ id: 'counter', answers: 'born', helper: '../shared/value.ts' }))
      const { kernel, host } = yield* ws.boot({ imports: 'closure' })
      yield* expectTag(yield* host.reload, 'Reloaded')
      const outcomes = yield* host.subscribe
      const watcher = yield* Effect.forkChild(host.watch)
      const both = yield* expectTag(yield* untilOutcome(save(2), outcomes), 'Reloaded')
      assert.deepStrictEqual(both.changes.changed, ['counter', 'greeter'])
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['2', 2])
      // The first save may be read as the watcher arms; this one needs its own event from outside every source.
      const again = yield* expectTag(yield* untilOutcome(save(3), outcomes), 'Reloaded')
      assert.strictEqual(again.generation, both.generation + 1)
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['3', 3])
      yield* Fiber.interrupt(watcher)
    }).pipe(Effect.provide(platform)),
  )
})

/** `twoOnOneHelper` after a save of 13 broke the greeter and the host took it back: the greeter runs 1, the counter 13. */
const takenBack = Effect.gen(function* () {
  const made = yield* twoOnOneHelper
  const { kernel, host } = yield* made.ws.boot({ imports: 'closure', probation: { window: '10 seconds', maxDefects: 1 } })
  yield* expectTag(yield* host.reload, 'Reloaded')
  const outcomes = yield* host.subscribe
  yield* made.save(13)
  yield* expectTag(yield* host.reload, 'Reloaded')
  yield* PubSub.take(outcomes)
  assert.isTrue(Exit.hasDies(yield* Effect.exit(kernel.invoke(greet, { name: '' }))))
  const reverted = yield* expectTag(yield* PubSub.take(outcomes).pipe(Effect.timeout('5 seconds')), 'Reverted')

  return { ...made, kernel, host, reverted, helper: made.ws.read('installation', 'shared.ts') }
})

describe.concurrent('going back to a version whose helper was another', () => {
  it.live('plugins.revert after a restart serves the helper that version ran', () =>
    Effect.gen(function* () {
      const { ws, save } = yield* twoOnOneHelper
      const before = yield* ws.boot({ imports: 'closure' })
      const first = yield* expectTag(yield* before.host.reload, 'Reloaded')
      yield* save(2)
      yield* expectTag(yield* before.host.reload, 'Reloaded')

      const { kernel, host } = yield* ws.boot({ imports: 'closure' })
      yield* expectTag(yield* host.reload, 'Reloaded')
      yield* expectTag(yield* kernel.invoke(pluginsRevert, { to: first.entry, restoreFiles: true }), 'Reverted')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['1', 1])
    }).pipe(Effect.provide(platform)),
  )

  it.live('writing a version back names the helper and its plugins, and what it replaced can be brought back', () =>
    Effect.gen(function* () {
      const { ws, save } = yield* twoOnOneHelper
      const { kernel, host } = yield* ws.boot({ imports: 'closure' })
      const first = yield* expectTag(yield* host.reload, 'Reloaded')
      yield* save(2)
      yield* expectTag(yield* host.reload, 'Reloaded')
      // Never loaded: only the disk holds it.
      yield* save(3)
      const back = yield* expectTag(yield* kernel.invoke(pluginsRevert, { to: first.entry, restoreFiles: true }), 'Reverted')
      assert.include(back.reason, 'installation/shared.ts written back, which installation/counter.plugin.ts and installation/greeter.plugin.ts import')
      assert.include(yield* ws.read('installation', 'shared.ts'), 'value = 1')
      assert.strictEqual((yield* host.reload)._tag, 'Unchanged')

      const replaced = (yield* host.history).find(entry => entry.reason?.includes('files on disk held') === true)
      yield* expectTag(yield* kernel.invoke(pluginsRevert, { to: replaced?.id ?? 0, restoreFiles: true }), 'Reverted')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['3', 3])
    }).pipe(Effect.provide(platform)),
  )

  it.live('restoreFiles: false serves the old helper after a restart and leaves the disk alone', () =>
    Effect.gen(function* () {
      const { ws, save } = yield* twoOnOneHelper
      const before = yield* ws.boot({ imports: 'closure' })
      const first = yield* expectTag(yield* before.host.reload, 'Reloaded')
      yield* save(2)
      yield* expectTag(yield* before.host.reload, 'Reloaded')

      const { kernel, host } = yield* ws.boot({ imports: 'closure' })
      yield* expectTag(yield* host.reload, 'Reloaded')
      yield* expectTag(yield* kernel.invoke(pluginsRevert, { to: first.entry, restoreFiles: false }), 'Reverted')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['1', 1])
      assert.include(yield* ws.read('installation', 'shared.ts'), 'value = 2')
      yield* expectTag(yield* host.reload, 'Kept')

      // The next process serves it too, until a file changes.
      const next = yield* ws.boot({ imports: 'closure' })
      yield* expectTag(yield* next.host.reload, 'Reloaded')
      assert.strictEqual(yield* next.kernel.invoke(greet, { name: '' }), '1')
      yield* save(4)
      yield* expectTag(yield* next.host.reload, 'Reloaded')
      assert.deepStrictEqual([yield* next.kernel.invoke(greet, { name: '' }), yield* next.kernel.invoke(born, {})], ['4', 4])
    }).pipe(Effect.provide(platform)),
  )

  it.live('a helper edit that breaks one plugin on probation takes back that plugin alone', () =>
    Effect.gen(function* () {
      const { kernel, host, reverted, helper } = yield* takenBack
      assert.deepStrictEqual(reverted.plugins, ['greeter'])
      assert.include(reverted.reason, 'greeter runs installation/shared.ts as it was before, counter still runs the new content')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['1', 13])
      assert.include(yield* helper, 'value = 13', 'the saved file is left as it is')
      yield* expectTag(yield* host.reload, 'Kept')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['1', 13])
    }).pipe(Effect.provide(platform)),
  )

  it.live('after a restart the plugin taken back still runs its old helper, and the next save of it reaches both', () =>
    Effect.gen(function* () {
      const { ws, save } = yield* takenBack
      const { kernel, host } = yield* ws.boot({ imports: 'closure' })
      yield* expectTag(yield* host.reload, 'Reloaded')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['1', 13])
      yield* save(5)
      yield* expectTag(yield* host.reload, 'Reloaded')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['5', 5])
    }).pipe(Effect.provide(platform)),
  )

  it.live('a version whose two plugins ran different contents of a helper is served, and the helper on disk is left alone', () =>
    Effect.gen(function* () {
      const { kernel, host, save, reverted, helper } = yield* takenBack
      yield* save(5)
      yield* expectTag(yield* host.reload, 'Reloaded')
      const back = yield* expectTag(yield* kernel.invoke(pluginsRevert, { to: reverted.entry, restoreFiles: true }), 'Reverted')
      assert.include(back.reason, 'left as it is on disk')
      assert.deepStrictEqual([yield* kernel.invoke(greet, { name: '' }), yield* kernel.invoke(born, {})], ['1', 13])
      assert.include(yield* helper, 'value = 5')
      yield* expectTag(yield* host.reload, 'Kept')
      assert.strictEqual(yield* kernel.invoke(greet, { name: '' }), '1', 'a file event does not undo it')
    }).pipe(Effect.provide(platform)),
  )

  it.live('a plugin taken back finds its old helper in a late import too', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      const fs = yield* FileSystem.FileSystem
      const save = (value: number) => fs.writeFileString(ws.fileOf('installation', 'late.ts'), `export const value = ${value}\n`)
      yield* save(1)
      yield* fs.writeFileString(
        ws.fileOf('installation', 'greeter.plugin.ts'),
        `import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { greet } from '../../../test/fixtures.ts'
export default definePlugin({ id: 'greeter', version: '1.0.0', setup: Effect.succeed([contribute(greet).impl({
  name: 'late', run: () => Effect.map(Effect.promise(() => import('./late')), ({ value }) => {
    if (value === 13) throw new Error('breaks on 13')
    return String(value)
  }) })]) })
`,
      )
      const { kernel, host } = yield* ws.boot({ imports: 'closure', probation: { window: '10 seconds', maxDefects: 1 } })
      yield* expectTag(yield* host.reload, 'Reloaded')
      assert.strictEqual(yield* kernel.invoke(greet, { name: '' }), '1')
      const outcomes = yield* host.subscribe
      yield* save(13)
      yield* expectTag(yield* host.reload, 'Reloaded')
      yield* PubSub.take(outcomes)
      assert.isTrue(Exit.hasDies(yield* Effect.exit(kernel.invoke(greet, { name: '' }))))
      yield* expectTag(yield* PubSub.take(outcomes).pipe(Effect.timeout('5 seconds')), 'Reverted')
      assert.strictEqual(yield* kernel.invoke(greet, { name: '' }), '1')
    }).pipe(Effect.provide(platform)),
  )
})

describe('what the history keeps of helper files', () => {
  it.live('each content once, nothing for a plugin without helpers, and pruning drops what no kept version ran', () =>
    Effect.gen(function* () {
      const { ws, fs, save, plugin } = yield* twoOnOneHelper
      const path = yield* Path.Path
      const blobs = path.join(path.dirname(path.dirname(ws.fileOf('installation', 'x'))), 'history', 'blobs')
      const texts = Effect.flatMap(fs.readDirectory(blobs), names => Effect.forEach(names, name => fs.readFileString(path.join(blobs, name))))
      const { host } = yield* ws.boot({ imports: 'closure', historyLimit: 2 })
      yield* expectTag(yield* host.reload, 'Reloaded')
      assert.strictEqual((yield* texts).filter(text => text === 'export const value = 1\n').length, 1, 'two plugins, one copy')
      const size = (yield* texts).length
      yield* fs.writeFileString(
        ws.fileOf('project', 'alone.plugin.ts'),
        `import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
export default definePlugin({ id: 'alone', version: '1.0.0', setup: Effect.succeed([]) })
`,
      )
      yield* expectTag(yield* host.reload, 'Reloaded')
      assert.strictEqual((yield* texts).length, size + 1, 'a plugin with no helper keeps its own file alone')
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each save is a version after the last
      for (const value of [2, 3, 4]) {
        yield* save(value)
        yield* expectTag(yield* host.reload, 'Reloaded')
      }
      yield* plugin('greeter', 'last')
      const last = yield* expectTag(yield* host.reload, 'Reloaded')
      const kept = (yield* texts).filter(text => text.startsWith('export const value'))
      assert.deepStrictEqual(kept, ['export const value = 4\n'])
      const entry = (yield* host.history).find(each => each.id === last.entry)
      const names = yield* fs.readDirectory(blobs)
      assert.isTrue(['installation/greeter.plugin.ts', 'installation/counter.plugin.ts'].every(key => names.includes(entry?.imports?.[key] ?? '')))
    }).pipe(Effect.provide(platform)),
  )
})
