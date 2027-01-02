import { Schema } from 'effect'
import { TextsOverrides } from './contracts.ts'

/**
 * The `texts` built-in entry, as data (the runtime builds the registry entry from it, `distribution-entries.ts`). It owns
 * the layered catalogue of every text this installation shows: a plugin's English, its own catalogues, a language pack,
 * and the installation's overrides, which are the `texts.overrides` setting: what differs from the defaults lists them,
 * `config.export` carries them to another machine, and a plugin's hot reload cannot touch them.
 *
 * On by default: setup reads nothing and starts nothing, a generation with no plugin declaring a text lists none, and a
 * plugin that declares texts without this plugin still loads and shows its English (`contributeTexts` skips through
 * `whenLoaded`). With it off, every surface renders the English written in the code: degraded, not broken.
 */
export const textsBuiltin = {
  id: 'texts',
  description:
    'Every text this installation shows, in one layered catalogue: a plugin’s English, the catalogues beside it, a language pack, then the overrides a person set here. Lists the keys and each language, checks the catalogues for unknown keys, keys two plugins claim, messages outside the ICU subset and translations the English has moved away from, and keeps what a model reads English unless a person said otherwise.',
  enabledByDefault: true,
  config: Schema.Struct({
    overrides: Schema.optionalKey(TextsOverrides).annotate({
      description:
        'What this installation shows instead, by language then key: one message where the source English or a catalogue says another. `texts.set` writes it, `texts.setForModels` marks an English one for models too. It belongs to the installation or a person’s profile, never to a project.',
    }),
  }),
  // Wording a person chose is a person's step: the three writes carry the person gate
  // (`packages/runtime-contracts/src/person-only.ts`), so an ordinary agent is refused with the step to ask for, and the
  // owner's own agent in full access runs one and is told how to take it back. The setting is the same step seen from
  // `config`, so it opens to that agent too: a mark that `stays` here would refuse the write the gate above let through.
  personSettings: ['overrides'],
  personAsks: {
    overrides: 'Ask for it with texts.set, texts.unset or texts.setForModels: the person makes the change there.',
  },
  // The overrides belong to the installation or a person's own profile: a project document neither supplies nor erases
  // them (`home-settings.test.ts` pins the same rule for `shortcuts.bindings`).
  homeSettings: ['overrides'],
  manifest: {
    tags: ['ui'] as const,
    area: 'general' as const,
    capabilities: { operations: ['texts.*'] },
  },
  load: async () => {
    const { textsPlugin } = await import('./plugin.ts')

    // Setup reads nothing and starts nothing: the overrides are read on the call that needs them.
    return [textsPlugin()]
  },
}
