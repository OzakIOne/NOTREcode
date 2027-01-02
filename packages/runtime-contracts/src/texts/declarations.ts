import { type Contribution, type ContributionSpec, type EachContribution } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect, Schema } from 'effect'
import { Declarations, type DeclaredTexts, type TextCatalogues, type TextDeclaration, TextsContribution } from './define.ts'

/**
 * How a plugin hands its texts to the `texts` plugin (`plans/work/i18n.md`, "Operations (the `texts` plugin)"): the one
 * query every loaded plugin adds its declaration to. English stays in the plugin's own code and translations stay beside
 * it, so the catalogue is data the `texts` plugin reads, never code it has to import.
 */

/** The id of `texts.declarations`, which `contributeTexts` names without loading the query's schema. */
export const textsDeclarationsId = 'texts.declarations'

/**
 * Every text the loaded plugins declare, one entry per plugin: its keys with their English, the hash of that English and
 * the note a translator needs, plus the catalogues it carries beside them and the messages it carries for other plugins.
 * `texts.list`, `texts.check` and `texts.catalogue` read this, and a plugin adds its own with `contributeTexts`.
 */
export const textsDeclarations = defineOperation({
  id: textsDeclarationsId satisfies typeof textsDeclarationsId,
  kind: 'query',
  exposure: ['ui'],
  description:
    'Every text the loaded plugins declare, one entry per plugin: each key with its English, the hash of that English and the note a translator needs, the catalogues the plugin carries for its own keys, and the messages a language pack carries for other plugins. The texts plugin reads it to list, check and render; a plugin adds its own with `contributeTexts`. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Array(TextsContribution),
})

type DeclarationsSpec = ContributionSpec<typeof textsDeclarations.input.Type, typeof textsDeclarations.output.Type, never, typeof textsDeclarations.kind>

/**
 * Adds a plugin's declaration to `texts.declarations` (a finalize contribution, like `contributeUi`), guarded by
 * `whenLoaded`, so a kernel without the texts plugin skips it and still loads the plugin. One call per plugin, in its
 * `setup`:
 *
 *     const texts = defineTexts('keep-awake', { holders: '{count, plural, one {# thread} other {# threads}} keep it awake' })
 *     contributeTexts({ texts, catalogues: { fr: { 'keep-awake.holders': { message: '…', source: '2f9c1a04' } } } })
 *
 * `catalogues` is what the plugin's own `texts/<language>.json` holds for its keys; `pack` is what a language pack holds
 * for other plugins'. The English a declaration names is the source: a model, a log and a surface with no catalogue read
 * it, whatever the layers over it say.
 */
export const contributeTexts = <Declaration extends TextDeclaration>(options: {
  readonly texts: DeclaredTexts<Declaration>
  readonly catalogues?: TextCatalogues
  readonly pack?: TextCatalogues
}): EachContribution => {
  const declared = Declarations.contributionOf(options.texts)
  const entry: TextsContribution = {
    ...declared,
    ...(options.catalogues === undefined ? {} : { catalogues: options.catalogues }),
    ...(options.pack === undefined ? {} : { pack: options.pack }),
  }
  const spec: DeclarationsSpec = {
    phase: 'finalize',
    name: `texts-${declared.plugin}`,
    map: (declarations: ReadonlyArray<TextsContribution>) => Effect.succeed([...declarations, entry]),
  }
  const contribution: Contribution = { operationId: textsDeclarationsId, spec }
  return whenLoaded(contribution)
}
