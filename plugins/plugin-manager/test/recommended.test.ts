import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, FileSystem, Path } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { onboardingStatus, pluginsApplyRecommended, pluginsCatalog, pluginsList, pluginsRecommended } from '../src/contracts.ts'
import { scratch, session, writeFixture } from './harness.ts'

// Each test boots a runtime: seconds, not milliseconds.
const boots = 30_000

/**
 * The first run's Recommended plugins step (plans/work/marketplace-plan.md D11): the recommended built-ins that are off
 * are offered once, as one multiple-choice prompt with each plugin's name and pitch; answering turns the picked ones on
 * and records the step as answered, also when nothing was picked.
 */
describe('the recommended plugins step', () => {
  it.live(
    'offers the off recommended built-ins as one multiple choice, turns the picked ones on, and is done once answered',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        // No public index here: what is offered comes from the build's own catalog pages.
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { catalog: { enabled: false } } } } } }),
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const before = yield* kernel.invoke(pluginsRecommended, {})
            assert.isFalse(before.decided)
            const offered = before.choices.map(choice => choice.id)
            assert.include(offered, 'backlog')
            assert.isTrue(before.choices.every(choice => choice.kind === 'builtin' && choice.install === null))
            // A plugin offered by name, never by id: the thread browser reads as Browser.
            assert.deepStrictEqual(
              before.choices.filter(choice => choice.name === choice.id).map(choice => choice.id),
              [],
            )
            assert.strictEqual(before.choices.find(choice => choice.id === 'agent-browser')?.name, 'Browser')

            const status = yield* kernel.invoke(onboardingStatus, {})
            const step = status.steps.find(each => each.plugin === 'harness' && each.id === 'recommended-plugins')
            assert.strictEqual(step?.status, 'todo')
            const prompt = step?.action?.prompts[0]
            assert.isTrue(prompt?.multiple)
            assert.deepStrictEqual(prompt?.choices, offered)
            // Nothing is ticked by default (council 2026-12-06: the person picks), and each row reads as a plugin, not an id.
            assert.strictEqual(prompt?.default, '')
            const backlogLabel = prompt?.labels.find(label => label.value === 'backlog')
            assert.strictEqual(backlogLabel?.label, before.choices.find(choice => choice.id === 'backlog')?.name)
            assert.isNotNull(backlogLabel?.detail ?? null)
            // A reader that counts only the required steps (`models.readiness`) never runs this optional step's catalog check.
            const required = yield* kernel.invoke(onboardingStatus, { required: true })
            assert.isTrue(required.steps.length > 0)
            assert.deepStrictEqual(
              required.steps.filter(each => each.optional).map(each => `${each.plugin}/${each.id}`),
              [],
            )

            const applied = yield* kernel.invoke(pluginsApplyRecommended, { ids: 'backlog, not-offered' })
            assert.deepStrictEqual(applied.enabled, ['backlog'])
            assert.deepStrictEqual(
              applied.pending.map(each => each.id),
              ['not-offered'],
            )
            const listed = yield* kernel.invoke(pluginsList, {})
            assert.strictEqual(listed.find(plugin => plugin.id === 'backlog')?.status, 'enabled')

            const after = yield* kernel.invoke(pluginsRecommended, {})
            assert.isTrue(after.decided)
            assert.notInclude(
              after.choices.map(choice => choice.id),
              'backlog',
            )
            const done = (yield* kernel.invoke(onboardingStatus, {})).steps.find(each => each.plugin === 'harness' && each.id === 'recommended-plugins')
            assert.strictEqual(done?.status, 'done')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'offers what the recommended setting names instead of the catalog pages, and Discover marks the same ones',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { catalog: { enabled: false }, recommended: ['whiteboard'] } } } } }),
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const offered = (yield* kernel.invoke(pluginsRecommended, {})).choices.map(choice => choice.id)
            assert.deepStrictEqual(offered, ['whiteboard'])
            const marked = (yield* kernel.invoke(pluginsCatalog, {})).entries.filter(entry => entry.recommended).map(entry => entry.id)
            assert.deepStrictEqual(marked, ['whiteboard'])
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  /**
   * A catalog plugin can live in a subfolder of the source it names (`MarketEntry.path`, a repository holding several).
   * The step installs it from that folder, and the command it hands back when an install does not go through names the
   * folder too: a plugin installed from the repository's root is not the plugin the person picked.
   */
  it.live(
    'installs a catalog plugin from the folder it names, and the command it hands back carries that folder',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        // One source holding several plugins, one holding a single plugin at its root, and one holding no manifest at all.
        const monorepo = path.join(dirs.sources, 'monorepo')
        const solo = path.join(dirs.sources, 'solo')
        const nowhere = path.join(dirs.sources, 'nowhere')
        yield* writeFixture({ directory: path.join(monorepo, 'plugins', 'scratchpad'), id: 'scratchpad' })
        yield* writeFixture({ directory: solo, id: 'standup-log' })
        const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
        const catalog = {
          version: 2,
          plugins: [
            {
              id: 'scratchpad',
              name: 'Scratchpad',
              description: 'A place to think beside the thread.',
              source: monorepo,
              version: '1.0.0',
              path: 'plugins/scratchpad',
              recommended: true,
            },
            {
              id: 'sketchpad',
              name: 'Sketchpad',
              description: 'Sketches beside the thread.',
              source: monorepo,
              version: '1.0.0',
              path: 'plugins/sketch pad; echo hi',
              recommended: true,
            },
            { id: 'standup-log', name: 'Standup log', description: 'What each day said.', source: solo, version: '1.0.0', recommended: true },
            { id: 'trail-log', name: 'Trail log', description: 'Where the way went.', source: nowhere, version: '1.0.0', recommended: true },
          ],
        }
        yield* server.serve(Effect.succeed(HttpServerResponse.text(JSON.stringify(catalog), { contentType: 'application/json' })))
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          `${JSON.stringify({
            plugins: {
              builtin: {
                'plugin-manager': { config: { catalog: { sources: [{ url: `${HttpServer.formatAddress(server.address)}/notrecode.catalog.json` }] } } },
              },
            },
          })}\n`,
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const offered = (yield* kernel.invoke(pluginsRecommended, {})).choices.filter(choice => choice.kind === 'index').map(choice => choice.id)
            assert.deepStrictEqual([...offered].sort(), ['scratchpad', 'sketchpad', 'standup-log', 'trail-log'])

            const applied = yield* kernel.invoke(pluginsApplyRecommended, { ids: 'scratchpad, sketchpad, standup-log, trail-log' })
            // `monorepo` holds no manifest of its own: the plugin kept in its `plugins/scratchpad` folder installs, so the
            // install was given that folder. `solo` is a plugin at its source's root and needs none.
            assert.deepStrictEqual([...applied.installed].sort(), ['scratchpad', 'standup-log'])
            const commandOf = (id: string) => applied.pending.find(each => each.id === id)?.command ?? ''
            assert.include(commandOf('sketchpad'), "--path 'plugins/sketch pad; echo hi'", 'the folder is one quoted word')
            assert.include(commandOf('trail-log'), nowhere)
            assert.notInclude(commandOf('trail-log'), '--path', 'a plugin at its source’s root is installed from the source itself')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
