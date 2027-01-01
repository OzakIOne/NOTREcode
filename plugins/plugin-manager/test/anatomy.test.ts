import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path } from 'effect'
import { pluginsAnatomy, pluginsDisable, pluginsEnable, pluginsImpact, pluginsInstall, pluginsList } from '../src/contracts.ts'
import { scratch, session, writeGreeter } from './harness.ts'

// Each test boots a runtime with the default built-ins: seconds, not milliseconds.
const boots = 30_000

describe('plugins.anatomy and plugins.impact', () => {
  it.live(
    'the anatomy of inbox lists the operations it serves, the slots it fills, what it needs and its area',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'inbox' })
            assert.strictEqual(anatomy.area, 'general')
            assert.include(anatomy.operations, 'inbox.list')
            assert.deepInclude(
              anatomy.ui.map(each => ({ kind: each.kind, slot: each.slot })),
              { kind: 'slot', slot: 'thread.row.badges' },
            )
            assert.deepInclude(
              anatomy.requires.map(each => each.id),
              'threads',
            )
            assert.isTrue(
              anatomy.contributions.every(each => !anatomy.operations.includes(each.operation)),
              'contributions are to other plugins’ operations',
            )
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  // Owner ask (plans/work/plugin-source.md, work line pse3dsc4): an agent asked to change a plugin finds where its
  // source is instead of guessing, and where the guide that says how to write it is.
  it.live(
    'names the source folder and the author guide of a built-in, never an empty path',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'inbox' })
            assert.strictEqual(anatomy.source?.kind, 'builtin')
            const directory = anatomy.source?.directory ?? ''
            assert.isTrue(path.isAbsolute(directory), `a built-in names the folder of this checkout: ${directory}`)
            assert.match(directory, /\/plugins\/inbox$/u)
            assert.strictEqual(anatomy.source?.entry, 'src/plugin.ts')
            assert.isTrue(yield* fs.exists(path.join(directory, 'src', 'plugin.ts')), 'its entry file is in that folder')
            assert.strictEqual(anatomy.source?.note, null, 'a known folder needs no note')
            assert.match(anatomy.guide ?? '', /\/docs\/guide\/plugin-author\.md$/u)
            assert.isTrue(yield* fs.exists(anatomy.guide ?? ''), 'the guide it names is a file of this checkout')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'names the content folder of the version that runs for an installed plugin, with its entry file',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            yield* kernel.invoke(pluginsInstall, { source, grant: ['trusted'] })
            const anatomy = yield* kernel.invoke(pluginsAnatomy, { id: 'greeter' })
            assert.strictEqual(anatomy.source?.kind, 'installed')
            const directory = anatomy.source?.directory ?? ''
            assert.isTrue(directory.startsWith(path.join(dirs.home, 'plugins', 'greeter', 'content')), `the folder the running version came from: ${directory}`)
            assert.strictEqual(anatomy.source?.entry, 'src/greeter.ts')
            assert.isTrue(yield* fs.exists(path.join(directory, 'src', 'greeter.ts')), 'the entry file is in that folder')
            assert.match(anatomy.guide ?? '', /plugin-author\.md$/u)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'turning threads off previews inbox among the plugins it turns off, and plugins.list carries area and core',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const impact = yield* kernel.invoke(pluginsImpact, { id: 'threads' })
            assert.include(impact.turnsOff, 'inbox')
            assert.notInclude(impact.turnsOff, 'threads')
            assert.isFalse(impact.core)
            assert.isTrue(
              impact.ui.some(each => each.plugin === 'inbox'),
              'the inbox’s UI goes with it',
            )
            const manager = yield* kernel.invoke(pluginsImpact, { id: 'plugin-manager' })
            assert.isTrue(manager.core)
            const list = yield* kernel.invoke(pluginsList, {})
            const row = list.find(each => each.id === 'plugin-manager')
            assert.strictEqual(row?.area, 'plugins')
            assert.isTrue(row?.core)
            const refused = yield* Effect.flip(kernel.invoke(pluginsDisable, { id: 'threads' }))
            assert.include(refused.hint, 'notre plugins impact threads')
            assert.include(refused.hint, '--with-dependents')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'withDependents turns the plugins that need it off in one change, names them in enabling order, and they come back in that order',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // The people built-ins load only on a home that shares (multiplayer M34): members and its dependents are on here.
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ sharing: true }))
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const impact = yield* kernel.invoke(pluginsImpact, { id: 'members' })
            assert.include(impact.turnsOff, 'invites')
            const result = yield* kernel.invoke(pluginsDisable, { id: 'members', withDependents: true })
            assert.deepStrictEqual(result.turnedOff, ['members', ...impact.turnsOff])
            const statuses = new Map((yield* kernel.invoke(pluginsList, {})).map(each => [each.id, each.status]))
            for (const id of result.turnedOff ?? []) assert.strictEqual(statuses.get(id), 'disabled', `${id} is off`)
            for (const id of result.turnedOff ?? []) yield* kernel.invoke(pluginsEnable, { id })
            const back = new Map((yield* kernel.invoke(pluginsList, {})).map(each => [each.id, each.status]))
            for (const id of result.turnedOff ?? []) assert.notStrictEqual(back.get(id), 'disabled', `${id} is back on`)
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
