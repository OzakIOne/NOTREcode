import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type GenerationInfo, Kernel, Kernel as KernelService, type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { local } from '@notrecode/runtime'
import { registerPluginApiModules } from '@notrecode/runtime/plugin-api-registry'
import { Declarations, type TextLayer, TextsContribution } from '@notrecode/runtime-contracts/texts/define'
import { Text, Texts } from '@notrecode/runtime-contracts/texts/text'
import { Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { environment, platform, scratch } from './harness.ts'

/**
 * T0.6 (`plans/work/i18n.md`): a third-party plugin, a folder outside this repository, loaded after the runtime started,
 * declares its texts with `defineTexts` and shows its French with typed params. The override that holds the French is the
 * test's own layer — the `texts` plugin that will keep a person's is T1 — and the declaration's English stays the source
 * a log, a model or a reader with no catalogue gets.
 */

// As `apps/cli/src/start.ts` does: a plugin file's imports resolve to this process's copies, never a second Effect.
registerPluginApiModules(() => import('@notrecode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

/** The English the dropped plugin declares: the source, which a French override changes for people only. */
const reviewQueueEn = '{count, plural, =0 {no file to review} one {# file to review} other {# files to review}}'

/** What the test's override layer says in French: the same placeholders, the plural categories French has. */
const frenchOverride: TextLayer = {
  fr: { 'review-queue.files': '{count, plural, =0 {aucun fichier à relire} one {# fichier à relire} other {# fichiers à relire}}' },
}

/**
 * A third-party plugin as a person installs one: the public API and nothing of this repository. It declares its texts
 * once, and its operation answers a `Text` with a plural's typed parameter beside the declaration a surface reads.
 */
const droppedPlugin = `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Declarations, defineTexts, TextsContribution } from '@notrecode/runtime-contracts/texts/define'
import { Text } from '@notrecode/runtime-contracts/texts/text'
import { Effect, Schema } from 'effect'

const texts = defineTexts('review-queue', {
  files: ${JSON.stringify(reviewQueueEn)},
})

const show = defineOperation({
  id: 'review-queue.show',
  kind: 'query',
  description: 'Shows how many files wait for review.',
  input: Schema.Struct({ count: Schema.Number }),
  output: Schema.Struct({ text: Text, texts: TextsContribution }),
})

export default definePlugin({
  id: 'review-queue',
  version: '1.0.0',
  operations: [show],
  setup: Effect.succeed([
    contribute(show).impl({
      name: 'review-queue',
      run: input => Effect.succeed({ text: texts.files({ count: input.count }), texts: Declarations.contributionOf(texts) }),
    }),
  ]),
})
`

/** What the dropped plugin's operation answers, decoded from the wire: a text and the declaration it came from. */
const Shown = Schema.Struct({ text: Text, texts: TextsContribution })

const asLocal = withInvocation(human('local', { correlationId: 'texts-plugin-file' }))

const session = <A, E>(dirs: { readonly home: string; readonly project: string }, use: Effect.Effect<A, E, Kernel>) =>
  use.pipe(
    Effect.provide(
      local({ project: dirs.project, pluginLoad: 'watch' }).pipe(
        Layer.provideMerge(environment({ NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project, NOTRECODE_SHARED_SERVER: 'off' })),
      ),
    ),
  )

describe('a third-party plugin that declares its texts, loaded after start (T0.6)', () => {
  it.live(
    'shows its French with typed params through an override layer, and its English stays the source',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dirs = yield* scratch
          // `$NOTRECODE_HOME/plugins` is the installation source the plugin host always watches.
          const plugins = path.join(dirs.home, 'plugins')
          yield* fs.makeDirectory(plugins, { recursive: true })
          yield* dirs.writeJson(dirs.installationFile, {})

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              const booted = yield* kernel.generation
              assert.isFalse(
                booted.plugins.some(plugin => plugin.id === 'review-queue'),
                'the plugin arrives after the runtime started, not with it',
              )

              const installed = yield* untilGeneration(
                kernel,
                fs.writeFileString(path.join(plugins, 'review-queue.plugin.ts'), droppedPlugin),
                booted.id,
                info => info.plugins.some(plugin => plugin.id === 'review-queue'),
              )
              assert.isAbove(installed.id, booted.id)

              const shown = Schema.decodeUnknownSync(Shown)(yield* kernel.invokeEncoded('review-queue.show', { count: 3 }).pipe(asLocal))
              // A typed parameter crossed the wire as a number, so the catalogue's `plural` writes English or French.
              assert.deepStrictEqual(shown.text.params, { count: 3 })
              assert.strictEqual(shown.text.en, reviewQueueEn, 'the text carries the English its plugin declares')
              const declared = shown.texts.keys.find(entry => entry.key === 'review-queue.files')
              assert.strictEqual(declared?.h, shown.text.h, 'the declaration and the text are the same English, which is what lets French show')

              // The override layer the test holds: the declaration's English, and what French says for the key.
              const catalogue = Declarations.catalogue([shown.texts], [frenchOverride])
              assert.strictEqual(Texts.render(shown.text, { language: 'fr', catalogue }), '3 fichiers à relire')

              // English stays the source: a log, a model or a reader with no catalogue reads what the plugin declared.
              assert.strictEqual(Texts.render(shown.text, { language: 'en', catalogue }), '3 files to review')
              assert.strictEqual(Texts.render(shown.text, { language: 'fr' }), '3 files to review')
              assert.strictEqual(Texts.render(shown.text, { language: 'fr', catalogue: Declarations.catalogue([shown.texts]) }), '3 files to review')
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    // One in-process boot of the runtime, a plugin module load and one watched generation.
    60_000,
  )
})

/**
 * The generation an edit deserves, repeated until it arrives: `fs.watch` can drop the one event a single write makes on a
 * loaded machine, and a rewrite is what the plugin host reacts to, so each attempt writes again instead of waiting longer
 * on an event that never lands (`apps/cli/test/long-lived-reload.test.ts` waits the same way).
 */
const untilGeneration = <E>(kernel: KernelShape, edit: Effect.Effect<void, E>, after: number, when: (info: GenerationInfo) => boolean) =>
  edit.pipe(
    Effect.andThen(
      Effect.timeoutOption(
        kernel.generations.pipe(
          Stream.filter(info => info.id > after && when(info)),
          Stream.runHead,
        ),
        '1 second',
      ),
    ),
    Effect.map(Option.flatten),
    Effect.flatMap(found => (Option.isSome(found) ? Effect.succeed(found.value) : Effect.fail('no generation yet' as const))),
    Effect.retry({ times: 20 }),
  )
