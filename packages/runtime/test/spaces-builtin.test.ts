import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, Layer, Option } from 'effect'
import { builtinPlugins, local, type ProfileOptions, type Runtime, runtimeInfo } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const session = <A, E>(options: { readonly home: string; readonly profile?: ProfileOptions; readonly use: Effect.Effect<A, E, Kernel | Runtime> }) =>
  options.use.pipe(Effect.provide(local(options.profile).pipe(Layer.provide(environment({ NOTRECODE_HOME: options.home })))))

/**
 * The spaces built-in is opt-in (spaces plan §2.8, lead decision 2026-11-26): an installation pays no operation, no
 * Yjs import and no table until it asks. Enabling it enables the two built-ins its page bodies and media need, and its
 * ids are registered after drafts, whose operations every body call goes through, and before members, whose guards read
 * a page's scope from `spaces.scopeOf`.
 */
describe('the spaces built-in', () => {
  it('is registered off by default, after drafts and before members, and requires the two stores its bodies use', () => {
    const ids = builtinPlugins.map(entry => entry.id)
    const spaces = builtinPlugins.find(entry => entry.id === 'spaces')
    assert.isDefined(spaces, 'the runtime ships the spaces entry')
    assert.isFalse(spaces.enabledByDefault, 'spaces is opt-in: it adds fifteen operations to every agent')
    assert.include(spaces.description, 'Markdown pages', 'the settings catalog explains what the built-in is for')
    assert.deepStrictEqual(spaces.manifest?.requires?.plugins, ['drafts', 'artifacts'], 'a page body is a draft and its media an artifact')
    assert.isBelow(ids.indexOf('drafts'), ids.indexOf('spaces'), 'spaces loads after drafts, whose operations its bodies call')
    assert.isAbove(ids.indexOf('members'), ids.indexOf('spaces'), 'members loads after spaces, whose scope it asks for')
  })

  it.live(
    'loads nothing on a fresh home, and enabling it enables drafts and artifacts with it',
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
            // `requires.plugins` is a dependency: a page body needs drafts and its media the artifact store.
            for (const id of ['drafts', 'artifacts', 'spaces']) assert.include(enabled, id, `enabling spaces enables ${id}`)
            assert.isTrue(Option.isSome(yield* Effect.option(kernel.operation('spaces.page.read'))), 'the page operations are registered')
            const created = yield* kernel.invokeEncoded('spaces.create', { title: 'Launch', scope: { kind: 'team' } })
            assert.include(JSON.stringify(created), 'launch', 'the tree works: a space is created through the registered operation')
          }),
        })
      }).pipe(Effect.provide(platform)),
    10_000,
  )
})
