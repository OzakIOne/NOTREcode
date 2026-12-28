import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Layer, Option } from 'effect'
import { local, type ProfileOptions, type Runtime, runtimeInfo, distributionBuiltins } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/** The distribution's built-in entries, the runtime's and those its plugin packages carry. */
const builtinPlugins = await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer)))

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

/**
 * Spaces resolves Drafts when a page body is used. Its checkpoint observer binds through whenLoaded.
 * Members explicitly declares that it loads after Spaces so its guards can ask for a page's scope.
 */
describe('the spaces built-in', () => {
  it('is opt-in, keeps its stores optional and precedes Members', () => {
    const ids = builtinPlugins.map(entry => entry.id)
    const spaces = builtinPlugins.find(entry => entry.id === 'spaces')
    assert.isDefined(spaces, 'the runtime ships the spaces entry')
    assert.isFalse(spaces.enabledByDefault, 'spaces is opt-in: it adds fifteen operations to every agent')
    assert.include(spaces.description, 'Markdown pages', 'the settings catalog explains what the built-in is for')
    const required = spaces.manifest?.requires?.plugins ?? []
    assert.notInclude(required, 'drafts')
    assert.notInclude(required, 'artifacts')
    assert.isAbove(ids.indexOf('members'), ids.indexOf('spaces'), 'members loads after spaces, whose scope it asks for')
  })

  it.live(
    'registers only when enabled and reads a page body through the default Drafts provider',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const fresh = yield* kernel.invoke(runtimeInfo, {})
            assert.notInclude(fresh.plugins.builtin, 'spaces', 'a fresh installation does not load spaces')
            assert.isTrue(Option.isNone(yield* Effect.option(kernel.operation('spaces.create'))), 'no spaces operation exists until it is enabled')
          }),
        })

        yield* dirs.writeJson(dirs.installationFile, { plugins: { builtin: { spaces: { enabled: true } } } })
        yield* session({
          home: dirs.home,
          profile: { project: dirs.project, pluginLoad: 'off' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const enabled = (yield* kernel.invoke(runtimeInfo, {})).plugins.builtin
            for (const id of ['drafts', 'artifacts', 'spaces']) assert.include(enabled, id)
            assert.isTrue(Option.isSome(yield* Effect.option(kernel.operation('spaces.page.read'))), 'the page operations are registered')
            const created = yield* kernel.invokeEncoded('spaces.create', { title: 'Launch', scope: { kind: 'team' } })
            assert.include(JSON.stringify(created), 'launch', 'the tree works: a space is created through the registered operation')
            yield* kernel.invokeEncoded('spaces.page.create', { space: 'launch', title: 'Plan', text: 'Ready to ship' })
            const page = yield* kernel.invokeEncoded('spaces.page.read', { page: 'launch/plan' })
            assert.isObject(page)
            assert.deepInclude(page, { text: 'Ready to ship' })
          }),
        })
      }).pipe(Effect.provide(platform)),
    10_000,
  )
})
