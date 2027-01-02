import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { ContentHash } from '@notrecode/kernel/hash'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type GenerationInfo, Kernel as KernelService, type KernelShape } from '@notrecode/kernel/kernel-service'
import { type Plugin } from '@notrecode/kernel/plugin'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { distributionBuiltins, local, type RuntimeServices } from '@notrecode/runtime'
import { registerPluginApiModules } from '@notrecode/runtime/plugin-api-registry'
import { toolsList } from '@notrecode/runtime-contracts/exposure'
import type { NotificationEvent } from '@notrecode/runtime-contracts/notifications'
import { personGateStandIn } from '@notrecode/runtime-contracts/person-only-testing'
import { textsCatalogue, textsCheck, textsList, textsSet, textsSetForModels, textsUnset } from '@notrecode/texts'
import { Text, Texts } from '@notrecode/runtime-contracts/texts/text'
import { Effect, FileSystem, Layer, Option, Path, Queue, Schema, Stream } from 'effect'
import { assert } from '@effect/vitest'
import { environment, platform, scratch } from './harness.ts'

/**
 * T1.1 (`plans/work/i18n.md`): the `texts` plugin over a real runtime, on a scratch home. A plugin dropped into the
 * installation declares its English and carries its French, as `texts/fr.json` would; a person overrides one text and it
 * survives that plugin's next generation; a changed English marks the French stale; a model keeps reading the source
 * English; and changing what a model reads is a person's, through `texts.setForModels` only.
 */

// As `apps/cli/src/start.ts` does: a plugin file's imports resolve to this process's copies, never a second Effect.
registerPluginApiModules(() => import('@notrecode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

/** The English the dropped plugin declares: the source, which a French catalogue and an override sit over. */
const reviewQueueEn = '{count, plural, =0 {no file to review} one {# file to review} other {# files to review}}'

/** The same text with new words, as a plugin's author changes it: the French written from the old English turns stale. */
const reviewQueueEnMoved = '{count, plural, =0 {nothing to review} one {# file waiting for review} other {# files waiting for review}}'

/** What the plugin's own French catalogue says, from the English above. */
const reviewQueueFr = '{count, plural, =0 {aucun fichier à relire} one {# fichier à relire} other {# fichiers à relire}}'

/** What a person writes instead of the source English, for people only. */
const reviewQueueEnOverride = '{count, plural, =0 {nothing to ship} one {# file to ship} other {# files to ship}}'

/** What the person then decides a model reads too. */
const reviewQueueEnForModels = '{count, plural, =0 {nothing to ship} one {# file to ship for a model} other {# files to ship for a model}}'

/** A second text the plugin declares: two writes at once change two keys of the one overrides setting. */
const reviewQueueWaitingEn = 'Nothing waits for review'

/** A message naming a placeholder its source English does not have: `{owner}` is nowhere in the text above. */
const reviewQueueEnStray = '{count, plural, =0 {nothing to ship} one {# file for {owner}} other {# files for {owner}}}'

/**
 * A third-party plugin as a person installs one: the public API and nothing of this repository. It declares its texts
 * once, answers a `Text` with a plural's typed parameter, and carries its French beside it with the hash of the English it
 * was written from.
 */
const droppedPlugin = (options: { readonly en: string; readonly source: string }) => `import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { contributeTexts } from '@notrecode/runtime-contracts/texts/declarations'
import { defineTexts } from '@notrecode/runtime-contracts/texts/define'
import { Text } from '@notrecode/runtime-contracts/texts/text'
import { Effect, Schema } from 'effect'

const texts = defineTexts('review-queue', { files: ${JSON.stringify(options.en)}, waiting: ${JSON.stringify(reviewQueueWaitingEn)} })

const show = defineOperation({
  id: 'review-queue.show',
  kind: 'query',
  description: 'Shows how many files wait for review.',
  input: Schema.Struct({ count: Schema.Number }),
  output: Schema.Struct({ text: Text }),
})

export default definePlugin({
  id: 'review-queue',
  version: '1.0.0',
  operations: [show],
  setup: Effect.succeed([
    contribute(show).impl({
      name: 'review-queue',
      run: input => Effect.succeed({ text: texts.files({ count: input.count }) }),
    }),
    contributeTexts({
      texts,
      catalogues: { fr: { 'review-queue.files': { message: ${JSON.stringify(reviewQueueFr)}, source: ${JSON.stringify(options.source)} } } },
    }),
  ]),
})
`

/**
 * A second plugin that declares the dropped plugin's key too: two plugins claiming one key, which `texts.check` reports
 * and every read refuses. A key belongs to the plugin whose namespace it names, not to the file it is written in.
 */
const alsoDeclaresTheKey = `import { definePlugin } from '@notrecode/kernel/plugin'
import { contributeTexts } from '@notrecode/runtime-contracts/texts/declarations'
import { defineTexts } from '@notrecode/runtime-contracts/texts/define'
import { Effect } from 'effect'

const texts = defineTexts('review-queue', { files: 'Waiting, once more' })

export default definePlugin({
  id: 'review-queue-again',
  version: '1.0.0',
  operations: [],
  setup: Effect.succeed([contributeTexts({ texts })]),
})
`

/** What the dropped plugin's own operation answers: a text, whose `en` is the source English its plugin wrote. */
const Shown = Schema.Struct({ text: Text })

/** A plugin outside this repository offers its operation only by id, so its answer is decoded here. */
const shown = (kernel: KernelShape, count: number, as: typeof person) =>
  kernel.invokeEncoded('review-queue.show', { count }).pipe(as, Effect.flatMap(Schema.decodeUnknownEffect(Shown)))

const person = withInvocation(human('local', { correlationId: 'texts' }))
const model = withInvocation(agent('agent:texts', { onBehalfOf: { id: 'local', kind: 'human' } }))

/** One boot of a real installation on the scratch home: the entries this build ships, and this plugin among them. */
/**
 * The distribution, plus the config built-in: a person's overrides are the `texts.overrides` setting, so this boot needs
 * the plugin that writes and reads settings (a bare test boot composes only what the file reaches).
 */
const builtins = withConfigBuiltin(await Effect.runPromise(distributionBuiltins().pipe(Effect.provide(NodeServices.layer))))

/**
 * One session on the scratch home. `plugins` adds fixtures to every generation: the person gate's answer, so an agent's
 * step is examined without running a turn (the distribution's own answer needs one), and the notices it sends.
 */
const session = <A, E>(
  dirs: { readonly home: string; readonly project: string },
  use: Effect.Effect<A, E, KernelService>,
  plugins: ReadonlyArray<Plugin<RuntimeServices>> = [],
) =>
  use.pipe(
    Effect.provide(
      local({ project: dirs.project, pluginLoad: 'watch', builtins: () => builtins, plugins }).pipe(
        Layer.provideMerge(environment({ NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project, NOTRECODE_SHARED_SERVER: 'off' })),
      ),
    ),
  )

/** What French says for the key the dropped plugin declares, or undefined when nothing writes it. */
const french = (listing: typeof textsList.output.Type) => listing.texts.find(text => text.key === 'review-queue.files')?.languages['fr']

const listed = (kernel: KernelShape, input: { readonly plugin?: string; readonly language?: string }) => kernel.invoke(textsList, input).pipe(person)

const set = (kernel: KernelShape, input: typeof textsSet.input.Type) => kernel.invoke(textsSet, input).pipe(person)

const checked = (kernel: KernelShape, input: { readonly plugin?: string }) => kernel.invoke(textsCheck, input).pipe(person)

const catalogue = (kernel: KernelShape, input: { readonly plugin?: string; readonly forModels?: boolean }, as = person) =>
  kernel.invoke(textsCatalogue, input).pipe(as)

/** What `config.get` says about the setting a person's overrides live in, read by id: this plugin depends on no config package. */
const OverridesSetting = Schema.Struct({
  settings: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.Json, source: Schema.String, modified: Schema.Boolean })),
})

const overridesSetting = (kernel: KernelShape) =>
  kernel.invokeEncoded('config.get', { key: 'texts.overrides' }).pipe(person, Effect.flatMap(Schema.decodeUnknownEffect(OverridesSetting)))

/**
 * The next notice the owner receives, or none: an observer runs detached (`startObserversAtOnce`), so a call returns
 * before the notice it sends, and the queue is the readiness signal the test waits on.
 */
const noticeOf = (notices: Queue.Queue<NotificationEvent>) => Queue.take(notices).pipe(Effect.timeoutOption('5 seconds'))

/** The three writes a person makes, one call each: what an agent may ask for and what it is refused. */
const writes = (kernel: KernelShape): ReadonlyArray<readonly [string, Effect.Effect<unknown, unknown, KernelService>]> => [
  ['texts.set', kernel.invoke(textsSet, { key: 'review-queue.files', language: 'en', message: reviewQueueEnOverride })],
  ['texts.unset', kernel.invoke(textsUnset, { key: 'review-queue.files', language: 'en' })],
  ['texts.setForModels', kernel.invoke(textsSetForModels, { key: 'review-queue.files', message: reviewQueueEnForModels })],
]

describe('the texts plugin', () => {
  it.live(
    'keeps a person’s override through the next generation of the plugin that declares the text',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dirs = yield* scratch
          const plugins = path.join(dirs.home, 'plugins')
          const file = path.join(plugins, 'review-queue.plugin.ts')
          yield* fs.makeDirectory(plugins, { recursive: true })
          yield* dirs.writeJson(dirs.installationFile, {})
          yield* fs.writeFileString(file, droppedPlugin({ en: reviewQueueEn, source: ContentHash.short(reviewQueueEn) }))

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              const booted = yield* kernel.generation
              assert.isTrue(
                booted.plugins.some(plugin => plugin.id === 'review-queue'),
                'the dropped plugin loads with the boot, and its French is the layer over its English',
              )

              // The plugin's own catalogue speaks, from the English it was written from: nothing is stale yet.
              const first = yield* listed(kernel, { plugin: 'review-queue' })
              assert.deepInclude(french(first), { message: reviewQueueFr, layer: 'plugin', stale: false, forModels: false })
              assert.strictEqual(french(first)?.source, ContentHash.short(reviewQueueEn), 'the plugin says which English it translated')

              // A person changes the French for this installation: an override, not a second French in the plugin.
              const written = yield* set(kernel, { key: 'review-queue.files', language: 'fr', message: 'un fichier de plus à relire' })
              assert.deepInclude(written.languages['fr'], { message: 'un fichier de plus à relire', layer: 'override', stale: false, forModels: false })
              assert.isNull(written.languages['fr']?.source ?? null, 'an override is made from nothing, so it never turns stale')

              // It is a setting, not a file of ours: what differs from the defaults lists it, and `config.export` carries it.
              const setting = (yield* overridesSetting(kernel)).settings[0]
              assert.deepInclude(setting, {
                key: 'texts.overrides',
                value: { fr: { 'review-queue.files': { message: 'un fichier de plus à relire' } } },
                modified: true,
                source: 'installation',
              })

              // The plugin's author ships a new generation: the code is reloaded, the override is not part of it.
              const reloaded = yield* untilGeneration(
                kernel,
                fs.writeFileString(file, `${droppedPlugin({ en: reviewQueueEn, source: ContentHash.short(reviewQueueEn) })}\n// shipped again\n`),
                booted.id,
                info => info.id > booted.id,
              )
              assert.isAbove(reloaded.id, booted.id)

              const after = yield* listed(kernel, { plugin: 'review-queue' })
              assert.deepInclude(
                french(after),
                { message: 'un fichier de plus à relire', layer: 'override', stale: false, forModels: false },
                'the person keeps the words they chose after the plugin reloads',
              )
              const kept = (yield* overridesSetting(kernel)).settings[0]
              assert.deepInclude(kept, { modified: true, value: { fr: { 'review-queue.files': { message: 'un fichier de plus à relire' } } } })

              // Dropping the override lets the next layer speak again: the plugin's own French, from its own English.
              const dropped = yield* kernel.invoke(textsUnset, { key: 'review-queue.files', language: 'fr' }).pipe(person)
              assert.deepInclude(dropped.text?.languages['fr'], { message: reviewQueueFr, layer: 'plugin', stale: false })
              const gone = (yield* overridesSetting(kernel)).settings[0]
              assert.deepInclude(gone, { value: null, modified: false, source: 'default' }, 'nothing is overridden here any more')
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'marks a translation stale in texts.list and texts.check when its English moves',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dirs = yield* scratch
          const plugins = path.join(dirs.home, 'plugins')
          const file = path.join(plugins, 'review-queue.plugin.ts')
          yield* fs.makeDirectory(plugins, { recursive: true })
          yield* dirs.writeJson(dirs.installationFile, {})
          // French written from the English as it reads now: fresh.
          yield* fs.writeFileString(file, droppedPlugin({ en: reviewQueueEn, source: ContentHash.short(reviewQueueEn) }))

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              const booted = yield* kernel.generation
              const fresh = yield* listed(kernel, { plugin: 'review-queue' })
              assert.isFalse(french(fresh)?.stale ?? true)
              const clean = yield* checked(kernel, { plugin: 'review-queue' })
              assert.deepStrictEqual(clean.findings, [], 'nothing is wrong with a catalogue written from the English beside it')

              // The author rewords the English; the French stays, because better a slightly wrong translation than English.
              yield* untilGeneration(
                kernel,
                fs.writeFileString(file, droppedPlugin({ en: reviewQueueEnMoved, source: ContentHash.short(reviewQueueEn) })),
                booted.id,
                info => info.id > booted.id,
              )

              const moved = yield* listed(kernel, { plugin: 'review-queue' })
              assert.strictEqual(french(moved)?.stale, true, 'the French says it was written from another English')
              assert.strictEqual(french(moved)?.message, reviewQueueFr, 'the stale translation still shows')
              const moved_findings = yield* checked(kernel, { plugin: 'review-queue' })
              const stale = moved_findings.findings.filter(finding => finding.kind === 'stale')
              assert.deepStrictEqual(
                stale.map(finding => [finding.key, finding.language]),
                [['review-queue.files', 'fr']],
              )
              assert.match(stale[0]?.hint ?? '', /Translate it again from the new English/u, 'the finding carries the next step')
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'answers an agent the source English while a person reads the override',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dirs = yield* scratch
          const plugins = path.join(dirs.home, 'plugins')
          const file = path.join(plugins, 'review-queue.plugin.ts')
          yield* fs.makeDirectory(plugins, { recursive: true })
          yield* dirs.writeJson(dirs.installationFile, {})
          yield* fs.writeFileString(file, droppedPlugin({ en: reviewQueueEn, source: ContentHash.short(reviewQueueEn) }))

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation
              yield* set(kernel, { key: 'review-queue.files', language: 'en', message: reviewQueueEnOverride })

              const view = yield* shown(kernel, 3, person)
              assert.strictEqual(view.text.en, reviewQueueEn, 'the text carries the English its plugin writes, never an override')

              const people = yield* catalogue(kernel, { plugin: 'review-queue' })
              assert.strictEqual(Texts.render(view.text, { language: 'en', catalogue: people }), '3 files to ship', 'a person reads the override')

              // What a model reads: the source English, because no one said otherwise.
              const models = yield* catalogue(kernel, { plugin: 'review-queue', forModels: true }, model)
              assert.strictEqual(models['review-queue.files']?.en, reviewQueueEn)
              assert.strictEqual(Texts.render(view.text, { language: 'en', catalogue: models }), '3 files to review')
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'refuses an agent calling texts.setForModels, and takes the same call from a person',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dirs = yield* scratch
          const plugins = path.join(dirs.home, 'plugins')
          const file = path.join(plugins, 'review-queue.plugin.ts')
          yield* fs.makeDirectory(plugins, { recursive: true })
          yield* dirs.writeJson(dirs.installationFile, {})
          yield* fs.writeFileString(file, droppedPlugin({ en: reviewQueueEn, source: ContentHash.short(reviewQueueEn) }))

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation

              const refused = yield* Effect.flip(kernel.invoke(textsSetForModels, { key: 'review-queue.files', message: reviewQueueEnForModels }).pipe(model))
              const said = JSON.stringify(refused)
              assert.include(said, 'OperationDenied', 'a model never moves what a model reads')
              assert.include(said, 'only a person may')

              // The person's own call passes, and what a model reads follows it.
              const marked = yield* kernel.invoke(textsSetForModels, { key: 'review-queue.files', message: reviewQueueEnForModels }).pipe(person)
              assert.deepInclude(marked.languages['en'], { message: reviewQueueEnForModels, layer: 'override', stale: false, forModels: true })

              const models = yield* catalogue(kernel, { plugin: 'review-queue', forModels: true }, model)
              const view = yield* shown(kernel, 2, model)
              assert.strictEqual(Texts.render(view.text, { language: 'en', catalogue: models }), '2 files to ship for a model')
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'refuses texts.set on an English override marked for models, so a model keeps reading what the person chose',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { dirs } = yield* dropped

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation
              yield* kernel.invoke(textsSetForModels, { key: 'review-queue.files', message: reviewQueueEnForModels }).pipe(person)

              // A plain set would write the same language and the same key: it must not reach a model by the way.
              const refused = yield* Effect.flip(set(kernel, { key: 'review-queue.files', language: 'en', message: reviewQueueEnOverride }))
              assert.strictEqual(refused._tag, 'TextsRefused')
              assert.include(refused.message, 'review-queue.files')
              assert.include(refused.hint, 'notre texts set-for-models', 'the refusal names the step that changes what a model reads')

              const models = yield* catalogue(kernel, { plugin: 'review-queue', forModels: true }, model)
              assert.strictEqual(models['review-queue.files']?.messages['en'], reviewQueueEnForModels, 'a model still reads the English the person marked')
              const people = yield* catalogue(kernel, { plugin: 'review-queue' })
              assert.strictEqual(people['review-queue.files']?.messages['en'], reviewQueueEnForModels, 'and people read it too')
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'offers the three writes to an agent, which an ordinary one is refused and a full-access one runs with one notice each',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { dirs } = yield* dropped
          const notices = yield* Queue.unbounded<NotificationEvent>()
          const keep = (event: NotificationEvent) => Queue.offer(notices, event)

          // A plain agent: each of the three is refused with the step that asks the person, and no notice is sent.
          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation
              const exposed = (yield* kernel.invoke(toolsList, {})).tools.map(tool => tool.operation).filter(id => id.startsWith('texts.'))
              assert.deepStrictEqual(exposed.toSorted(), ['texts.catalogue', 'texts.check', 'texts.list', 'texts.set', 'texts.setForModels', 'texts.unset'])
              for (const [id, call] of writes(kernel)) {
                const refused = yield* Effect.flip(call.pipe(model))
                assert.include(JSON.stringify(refused), 'only a person may', `${id} is a person’s step`)
                assert.include(JSON.stringify(refused), 'Ask the person to', `${id} names the step to ask for`)
              }
              const listing = yield* kernel.invoke(textsList, { plugin: 'review-queue' }).pipe(model)
              assert.isAbove(listing.texts.length, 0, 'a read is every caller’s')
            }),
          )

          // The owner's own agent in full access: each of the three runs, and the owner is told once per step. The approval
          // mode is the installation's, as a person sets it before such a turn (`config set approvals.mode full-access`).
          yield* dirs.writeJson(dirs.installationFile, { approvals: { mode: 'full-access' } })
          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation
              for (const [id, call] of writes(kernel)) {
                yield* call.pipe(model)
                const notice = yield* noticeOf(notices)
                assert.isTrue(Option.isSome(notice), `${id}: one step, one notice`)
                assert.include(Option.getOrThrow(notice).title, id, 'the notice names the step the agent took')
                assert.include(Option.getOrThrow(notice).body, 'To undo it:', 'and how to take it back')
              }
              // One notice per step, not two: the operation's gate and the setting's gate do not both tell the owner.
              assert.isTrue(Option.isNone(yield* noticeOf(notices)), 'the three steps told the owner exactly three times')
            }),
            [personGateStandIn(true, keep)],
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'ignores a project’s own value for the overrides setting: they belong to the installation or a person’s profile',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { dirs, path, fs } = yield* dropped
          yield* dirs.writeJson(dirs.installationFile, { trust: { default: 'trusted' } })
          yield* dirs.writeJson(dirs.projectFile, {
            plugins: { builtin: { texts: { config: { overrides: { fr: { 'review-queue.files': { message: 'depuis le dépôt' } } } } } } },
          })
          assert.isTrue(yield* fs.exists(path.join(dirs.project, '.notrecode', 'config.json')), 'the project document is there, and trusted')

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation
              const listedNow = yield* listed(kernel, { plugin: 'review-queue' })
              assert.strictEqual(french(listedNow)?.message, reviewQueueFr, 'a project document supplies no wording')

              // What a person sets for this installation does speak, and lands in the installation.
              yield* set(kernel, { key: 'review-queue.files', language: 'fr', message: 'depuis ici' })
              const mine = yield* listed(kernel, { plugin: 'review-queue' })
              assert.strictEqual(french(mine)?.message, 'depuis ici')
              assert.deepInclude((yield* overridesSetting(kernel)).settings[0], { source: 'installation' })
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'keeps both of two writes made at once on different keys of the one overrides setting',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { dirs } = yield* dropped

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation
              yield* Effect.all(
                [
                  set(kernel, { key: 'review-queue.files', language: 'fr', message: 'un fichier' }),
                  set(kernel, { key: 'review-queue.waiting', language: 'fr', message: 'rien n attend' }),
                ],
                { concurrency: 'unbounded' },
              )

              const one = yield* listed(kernel, { plugin: 'review-queue' })
              const other = one.texts.find(text => text.key === 'review-queue.waiting')
              assert.strictEqual(french(one)?.message, 'un fichier', 'the first write survived')
              assert.strictEqual(other?.languages['fr']?.message, 'rien n attend', 'and so did the second')
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'drops an override of a key no plugin declares any more, the step texts.check tells the reader to run',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { dirs } = yield* dropped

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation
              // An override of a key whose plugin is gone: what a person has on a home where one was switched off.
              yield* kernel
                .invokeEncoded('config.set', { key: 'texts.overrides', value: { fr: { 'gone-away.files': { message: 'un texte orphelin' } } } })
                .pipe(person)
              const found = yield* checked(kernel, {})
              const orphan = found.findings.find(finding => finding.kind === 'unknown-key')
              assert.isDefined(orphan, 'texts.check names the key nothing declares')
              assert.include(orphan?.hint ?? '', 'notre texts unset', 'and the step that drops it')

              const dropped = yield* kernel.invoke(textsUnset, { key: 'gone-away.files', language: 'fr' }).pipe(person)
              assert.strictEqual(dropped.key, 'gone-away.files')
              assert.deepStrictEqual((yield* checked(kernel, {})).findings, [], 'nothing is left over')
              assert.deepInclude((yield* overridesSetting(kernel)).settings[0], { value: null, modified: false, source: 'default' })
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'reports a key two plugins declare instead of failing, naming both, and the reads’ hint names both too',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { dirs, path, fs } = yield* dropped
          yield* fs.writeFileString(path.join(dirs.home, 'plugins', 'review-queue-again.plugin.ts'), alsoDeclaresTheKey)

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation
              const found = yield* checked(kernel, { plugin: 'review-queue' })
              const duplicated = found.findings.find(finding => finding.kind === 'duplicate-key')
              assert.isDefined(duplicated, 'texts.check answers instead of failing')
              assert.include(duplicated?.problem ?? '', 'review-queue-again')
              assert.include(duplicated?.problem ?? '', 'review-queue.files')
              assert.include(duplicated?.hint ?? '', 'Keep one declaration', 'the finding carries the next step')

              const refused = yield* Effect.flip(listed(kernel, { plugin: 'review-queue' }))
              assert.include(refused.hint, 'review-queue-again', 'the read names both plugins too')
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'refuses a message for a model that names a placeholder its source English does not have',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { dirs } = yield* dropped

          yield* session(
            dirs,
            Effect.gen(function* () {
              const kernel = yield* KernelService
              yield* kernel.generation
              const refused = yield* Effect.flip(kernel.invoke(textsSetForModels, { key: 'review-queue.files', message: reviewQueueEnStray }).pipe(person))
              assert.include(refused.message, 'owner', 'the placeholder the source does not have')
              assert.include(refused.hint, 'count', 'and the ones it does')
            }),
          )
        }),
      ).pipe(Effect.provide(platform)),
    60_000,
  )
})

/** A scratch installation with the dropped plugin in it, as most of these tests begin. */
const dropped = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dirs = yield* scratch
  const plugins = path.join(dirs.home, 'plugins')
  yield* fs.makeDirectory(plugins, { recursive: true })
  yield* dirs.writeJson(dirs.installationFile, {})
  yield* fs.writeFileString(path.join(plugins, 'review-queue.plugin.ts'), droppedPlugin({ en: reviewQueueEn, source: ContentHash.short(reviewQueueEn) }))

  return { fs, path, dirs }
})

/**
 * The generation an edit deserves, repeated until it arrives: `fs.watch` can drop the one event a single write makes on a
 * loaded machine, and a rewrite is what the plugin host reacts to, so each attempt writes again instead of waiting longer
 * on an event that never lands (`apps/cli/test/long-lived-reload.test.ts` waits the same way).
 */
const untilGeneration = <E>(
  kernel: KernelShape,
  edit: Effect.Effect<void, E>,
  after: number,
  when: (info: GenerationInfo) => boolean,
): Effect.Effect<GenerationInfo, E | 'no generation yet'> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      yield* edit
      const found = yield* kernel.generations.pipe(
        Stream.filter(info => info.id > after && when(info)),
        Stream.runHead,
        Effect.timeoutOption('1 second'),
        Effect.map(Option.flatten),
      )
      if (Option.isSome(found)) return found.value
    }

    return yield* Effect.fail('no generation yet' as const)
  })
