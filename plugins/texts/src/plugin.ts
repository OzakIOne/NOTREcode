import { contribute } from '@notrecode/kernel/contribution'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { resolveSetting } from '@notrecode/runtime-contracts/config-resolve'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { textsDeclarations } from '@notrecode/runtime-contracts/texts/declarations'
import { Declarations, DuplicateTextKey, type TextsContribution } from '@notrecode/runtime-contracts/texts/define'
import { MessageFormat, MessageSyntaxError } from '@notrecode/runtime-contracts/texts/format'
import { Effect, Option, Result, Schema } from 'effect'
import { Catalogue, placeholdersOf } from './catalogue.ts'
import {
  type ListedText,
  type TextDropped,
  textsCatalogue,
  textsCheck,
  textsList,
  textsSet,
  textsSetForModels,
  TextsOverrides,
  TextsRefused,
  textsUnset,
} from './contracts.ts'
import { textsExposureEntries } from './exposures.ts'

/**
 * The `texts` plugin (`plans/work/i18n.md`, T1): it owns the layered catalogue every other plugin declares into. A
 * plugin's English is its `defineTexts` declaration, its own catalogues sit beside it, a language pack translates many
 * plugins at once, and a person's overrides are the `texts.overrides` setting — settings, so `config.export` carries them
 * and "what differs from the defaults" lists them, and a plugin's hot reload cannot touch them.
 *
 * What a person changes with `texts.set` is what people read. What a model reads stays the source English a plugin wrote,
 * unless a person changed it through `texts.setForModels`: a language pack must never be a way into an agent's prompt.
 */

/** The setting a person's overrides live in, as `config.export` and the settings page see it. */
const overridesKey = 'texts.overrides'

/** How many times a write reads the setting again after another writer changed it under it. */
const writeAttempts = 5

/**
 * This installation's overrides: what a person changed here, by language and key, as every layer above the default reads
 * it. Read on every call, so a write from another window or a new generation shows at once; a value that does not decode
 * reads as no override, with the warning `config.resolve` logs.
 */
const overridesOf = (): Effect.Effect<TextsOverrides, never, Kernel> =>
  resolveSetting({ key: overridesKey, schema: TextsOverrides }).pipe(Effect.map(Option.getOrElse((): TextsOverrides => ({}))))

/** What `config.get` answers for the overrides, cut down to the layer a write lands on and the value it holds there. */
const OverridesSetting = Schema.Struct({
  settings: Schema.Array(
    Schema.Struct({
      value: Schema.Json,
      source: Schema.Literals(['default', 'installation', 'profile', 'project', 'thread', 'env']),
    }),
  ),
})

/**
 * The overrides as the layer a write lands on holds them, and the value `config.set` must find there to write at all: the
 * installation's or the person's profile's own value, never the merged one. A read of the merged value would lose a write
 * another window made to another key in between, which is why the two are read apart.
 */
const overridesForWrite = Effect.fn('texts overrides for write')(function* (kernel: KernelShape) {
  const answer = yield* kernel.invokeEncoded('config.get', { key: overridesKey }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(OverridesSetting)),
    Effect.mapError(
      cause =>
        new TextsRefused({
          message: `the overrides could not be read: ${refusalIn(cause).message}`,
          hint: `Read it again with \`notre config get ${overridesKey}\`, then set the text once more.`,
        }),
    ),
  )
  const [setting] = answer.settings
  const own = setting !== undefined && (setting.source === 'installation' || setting.source === 'profile')

  return { expected: own ? (setting?.value ?? null) : null }
})

/**
 * A refusal from whatever a catalogue walk threw: the formatter's words and hint when it is its refusal, the two plugins
 * that claim a key when two do, else theirs.
 */
const refusedOf = (error: unknown, carriers: ReadonlyArray<string> = []): TextsRefused => {
  if (error instanceof MessageSyntaxError) return new TextsRefused({ message: error.message, hint: error.hint })
  if (error instanceof DuplicateTextKey) {
    const plugins = [error.plugin, error.again]
    const both = carriers.length > 0 ? carriers : plugins

    return new TextsRefused({
      message: `\`${error.key}\` is declared twice, by ${both.length > 1 && both.some(name => name !== both[0]) ? both.join(' and ') : `${error.plugin} twice, in two declarations of its texts`}, so no layer can say what it reads.`,
      hint: `Keep one declaration of \`${error.key}\`${both.length > 1 && both.some(name => name !== both[0]) ? ` (${both.join(', ')})` : ` (the plugin ${error.plugin})`}: \`notre texts check\` lists it, names where it is declared and carries the step.`,
    })
  }

  return new TextsRefused({
    message: `the catalogues could not be read: ${error instanceof Error ? error.message : String(error)}`,
    hint: 'Run `notre texts check` to see which catalogue is wrong, then fix it where it lives.',
  })
}

/**
 * The plugins that wrote each declaration, in the order `texts.declarations` answers them: the finalize contributions'
 * own plugin ids, which is what a key two declarations claim has to name. The declarations carry the namespace their keys
 * belong to, which is the same string for both claims; a generation whose plan cannot be read answers none, and the
 * refusal falls back to the namespace.
 */
const carriersOf = (kernel: KernelShape): Effect.Effect<ReadonlyArray<string>> =>
  kernel.explain(textsDeclarations).pipe(
    Effect.map(plan => plan.steps.filter(step => step.phase === 'finalize').map(step => step.plugin)),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )

/**
 * Reading a catalogue may throw (`Declarations.merge` refuses a key two plugins claim); the answer is a refusal instead,
 * and one about a duplicate names the plugins that wrote the two declarations.
 */
const attempt = <A>(work: () => A): Effect.Effect<A, TextsRefused, Kernel> =>
  Effect.suspend((): Effect.Effect<A, TextsRefused, Kernel> => {
    try {
      return Effect.succeed(work())
    } catch (error) {
      return error instanceof DuplicateTextKey
        ? Effect.flatMap(Kernel, kernel => Effect.flatMap(carriersOf(kernel), carriers => Effect.fail(refusedOf(error, carriers))))
        : Effect.fail(refusedOf(error))
    }
  })

/** Every declaration of the generation: the plugins' English, the catalogues they carry and the packs they hold. */
const declarationsOf = (kernel: KernelShape) => kernel.invoke(textsDeclarations, {})

/** A write names a key some plugin declares: an override without an English has nothing to read against. */
const declaredOrRefuse = (contributions: ReadonlyArray<TextsContribution>, key: string): Effect.Effect<void, TextsRefused, Kernel> =>
  attempt(() => Declarations.merge(contributions)[key]).pipe(Effect.flatMap(entry => (entry === undefined ? Effect.fail(unknownKey(key)) : Effect.void)))

const unknownKey = (key: string) =>
  new TextsRefused({
    message: `no loaded plugin declares \`${key}\`.`,
    hint: 'Run `notre texts` to see the keys here; a key is `<plugin>.<name>`, so the plugin that declares it has to be on.',
  })

/** A write names a message the one formatter reads: anything else would show its braces on a surface. */
const messageOrRefuse = (options: { readonly key: string; readonly language: string; readonly message: string }): Effect.Effect<void, TextsRefused> =>
  Effect.suspend(() => {
    try {
      MessageFormat.parse(options.message)

      return Effect.void
    } catch (error) {
      if (!(error instanceof MessageSyntaxError)) throw error

      return Effect.fail(new TextsRefused({ message: `${options.key} (${options.language}): ${error.message}`, hint: error.hint }))
    }
  })

/** The one text after a write, as every layer now says it. */
const listedAfter = (options: {
  readonly contributions: ReadonlyArray<TextsContribution>
  readonly overrides: TextsOverrides
  readonly key: string
}): Effect.Effect<ListedText, TextsRefused, Kernel> =>
  attempt(() => Catalogue.listedOne(options)).pipe(
    Effect.flatMap(found => (found === undefined ? Effect.fail(unknownKey(options.key)) : Effect.succeed(found))),
  )

/** The overrides with one language's key changed. The mark a model reads by is written only by `texts.setForModels`. */
const withOverride = (options: {
  readonly overrides: TextsOverrides
  readonly key: string
  readonly language: string
  readonly message: string
  readonly forModels: boolean
}): TextsOverrides => {
  const entry = options.forModels ? { message: options.message, forModels: true as const } : { message: options.message }
  const language = options.overrides[options.language] ?? {}

  return { ...options.overrides, [options.language]: { ...language, [options.key]: entry } }
}

/**
 * An English override a person marked for models is not a plain set's to change: the same key and language would write
 * over the wording an agent reads, a prompt cache away from what the person chose. `texts.setForModels` is the one step
 * that moves it, with the notice the gate sends the owner.
 */
const modelsMarkedOrRefuse = (options: {
  readonly overrides: TextsOverrides
  readonly key: string
  readonly language: string
}): Effect.Effect<void, TextsRefused> =>
  options.language === 'en' && options.overrides['en']?.[options.key]?.forModels === true
    ? Effect.fail(
        new TextsRefused({
          message: `${options.key} is English a person marked for models: \`texts.set\` would change what a model reads.`,
          hint: `Run \`notre texts set-for-models --key ${options.key} --message <text>\` to change it, or \`notre texts unset --key ${options.key}\` to drop it first.`,
        }),
      )
    : Effect.void

/**
 * A message a model reads names the placeholders its source English has and no others: a placeholder the caller of the
 * text cannot fill renders as nothing, and one the source does not have would never reach a reader.
 */
const placeholdersOrRefuse = (options: { readonly key: string; readonly message: string; readonly source: string }): Effect.Effect<void, TextsRefused> =>
  Effect.suspend(() => {
    const offered = placeholdersOf(MessageFormat.parse(options.message))
    const known = placeholdersOf(MessageFormat.parse(options.source))
    const stray = [...offered].filter(name => !known.has(name))
    const missing = [...known].filter(name => !offered.has(name))

    return stray.length === 0 && missing.length === 0
      ? Effect.void
      : Effect.fail(
          new TextsRefused({
            message: `${options.key}: the English source names ${[...known].map(name => `{${name}}`).join(', ') || 'no placeholder'}, and this message names ${[...offered].map(name => `{${name}}`).join(', ') || 'none'}.`,
            hint: `Write the message with exactly the source’s placeholders (${[...known].map(name => `{${name}}`).join(', ') || 'none'}).`,
          }),
        )
  })

/** The overrides without one language's key, dropping the language when nothing else says anything in it. */
const withoutOverride = (options: { readonly overrides: TextsOverrides; readonly key: string; readonly language: string }): TextsOverrides => {
  const { [options.key]: _dropped, ...rest } = options.overrides[options.language] ?? {}
  const { [options.language]: _emptied, ...others } = options.overrides

  return Object.keys(rest).length === 0 ? others : { ...others, [options.language]: rest }
}

/**
 * The refusal a store call answered: `invokeEncoded` wraps an operation's own error in `OperationFailed`, whose `error`
 * is the declared one, so a lost race is read under that envelope instead of taken for a failure of its own.
 */
const RefusedWrite = Schema.Struct({
  _tag: Schema.String,
  message: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.Struct({ _tag: Schema.String, message: Schema.optionalKey(Schema.String) })),
})

/** The tag and the words of a refusal, whichever envelope it crossed in. */
const refusalIn = (error: unknown) => {
  const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(RefusedWrite)(error))
  const inner = decoded?.error ?? decoded

  return { tag: inner?._tag ?? 'unknown', message: inner?.message ?? 'the installation refused it' }
}

/** Whether the store refused a write because another writer changed the setting since this one read it. */
const isConfigChanged = (error: unknown): boolean => refusalIn(error).tag === 'ConfigChanged'

/**
 * Writes the overrides into their setting, and takes the setting back when nothing is overridden any more: a home where
 * every override was dropped lists none, instead of an empty document.
 *
 * `change` reads the overrides it wants to write from and answers the document to store, so `config.set` can be told the
 * layer's value it was read from (`expected`): two writes at once on different keys both land, the loser reading again
 * instead of writing over the winner's key.
 */
const writeOverrides = Effect.fn('texts overrides write')(function* (change: (overrides: TextsOverrides) => TextsOverrides) {
  const kernel = yield* Kernel
  if (Option.isNone(yield* Effect.option(kernel.operation('config.set'))))
    return yield* Effect.fail(
      new TextsRefused({
        message: 'this generation has no `config` plugin, so a text cannot be kept',
        hint: 'Enable it (`notre plugins enable config`), then set the text again.',
      }),
    )

  for (let attempt = 1; attempt <= writeAttempts; attempt += 1) {
    const { expected } = yield* overridesForWrite(kernel)
    const next = change(yield* overridesOf())
    const write =
      Object.keys(next).length === 0
        ? kernel.invokeEncoded('config.unset', { key: overridesKey })
        : kernel.invokeEncoded('config.set', { key: overridesKey, value: next, expected })
    const tried = yield* Effect.result(write)
    if (Result.isSuccess(tried)) return

    // Another writer changed the setting between the read and the write: read it again, with what they left in it.
    if (!isConfigChanged(tried.failure) || attempt === writeAttempts)
      return yield* Effect.fail(
        new TextsRefused({
          message: `the overrides were not saved: ${refusalIn(tried.failure).message}`,
          hint: `Retry, or write ${overridesKey} yourself (\`notre config set ${overridesKey} …\`).`,
        }),
      )
  }
})

/**
 * The `texts` built-in: the query every plugin declares into, the three reads a surface and a translator use, and the
 * three writes a person uses. Every operation reaches every channel from one `exposeTools` entry (`exposures.ts`).
 *
 * The overrides are the `texts.overrides` setting, read on every call, so another window's `texts.set`, a copied home or
 * a new generation shows at once. Each write is held to the value the layer held when it was read (`config.set`'s
 * `expected`), and one that lost the race reads again: two changes made at once on different keys both land.
 */
export const textsPlugin = () =>
  definePlugin({
    id: 'texts',
    version: '0.1.0',
    operations: [textsDeclarations, textsList, textsCatalogue, textsCheck, textsSet, textsUnset, textsSetForModels],
    setup: Effect.succeed([
      // The base answer every plugin's declaration finalizes: a generation with no plugin declaring texts has none.
      contribute(textsDeclarations).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
      contribute(textsList).impl({
        name: 'catalogue',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const contributions = yield* declarationsOf(kernel)
            const overrides = yield* overridesOf()

            return yield* attempt(() => Catalogue.listing({ contributions, overrides, plugin: input.plugin, language: input.language }))
          }),
      }),
      contribute(textsCatalogue).impl({
        name: 'catalogue',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const contributions = yield* declarationsOf(kernel)
            const overrides = yield* overridesOf()

            return yield* attempt(() => Catalogue.catalogueOf({ contributions, overrides, plugin: input.plugin, forModels: input.forModels }))
          }),
      }),
      contribute(textsCheck).impl({
        name: 'catalogue',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const contributions = yield* declarationsOf(kernel)
            const overrides = yield* overridesOf()
            const carriers = yield* carriersOf(kernel)

            return { findings: yield* attempt(() => Catalogue.findings({ contributions, overrides, plugin: input.plugin, carriers })) }
          }),
      }),
      contribute(textsSet).impl({
        name: 'override',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const contributions = yield* declarationsOf(kernel)
            const language = input.language ?? 'en'
            yield* declaredOrRefuse(contributions, input.key)
            yield* messageOrRefuse({ key: input.key, language, message: input.message })
            yield* modelsMarkedOrRefuse({ overrides: yield* overridesOf(), key: input.key, language })
            yield* writeOverrides(overrides => withOverride({ overrides, key: input.key, language, message: input.message, forModels: false }))

            return yield* listedAfter({ contributions, overrides: yield* overridesOf(), key: input.key })
          }),
      }),
      contribute(textsUnset).impl({
        name: 'override',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const contributions = yield* declarationsOf(kernel)
            const language = input.language ?? 'en'
            // A key no plugin declares any more is exactly what an override outlives: `texts.check` sends the reader here
            // to drop it, so this write is the one that names no declaration.
            const current = yield* overridesOf()
            const listed = Effect.gen(function* () {
              const overrides = yield* overridesOf()
              const text = yield* attempt(() => Catalogue.listedOne({ contributions, overrides, key: input.key })).pipe(Effect.orElseSucceed(() => undefined))

              return { key: input.key, language, text: text ?? null } satisfies TextDropped
            })
            // A language nothing overrides changes nothing: no write, so no file change for a no-op.
            if (current[language]?.[input.key] === undefined) return yield* listed
            yield* writeOverrides(overrides => withoutOverride({ overrides, key: input.key, language }))

            return yield* listed
          }),
      }),
      contribute(textsSetForModels).impl({
        name: 'override',
        run: input =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const contributions = yield* declarationsOf(kernel)
            yield* declaredOrRefuse(contributions, input.key)
            yield* messageOrRefuse({ key: input.key, language: 'en', message: input.message })
            const declared = yield* attempt(() => Declarations.merge(contributions)[input.key]).pipe(
              Effect.flatMap(found => (found === undefined ? Effect.fail(unknownKey(input.key)) : Effect.succeed(found))),
            )
            yield* placeholdersOrRefuse({ key: input.key, message: input.message, source: declared.en })
            yield* writeOverrides(overrides => withOverride({ overrides, key: input.key, language: 'en', message: input.message, forModels: true }))

            return yield* listedAfter({ contributions, overrides: yield* overridesOf(), key: input.key })
          }),
      }),
      whenLoaded(exposeTools({ name: 'texts', entries: textsExposureEntries })),
    ]),
  })
