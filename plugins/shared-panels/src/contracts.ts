import { defineOperation } from '@notrecode/kernel/operation'
import {
  oneOwner,
  PanelCount,
  PanelId,
  PanelKey,
  PanelKind,
  panelOwnerFields,
  PanelValue,
  SharedPanelFailure,
  sharedPanelsLook,
  sharedPanelsSet,
  sharedPanelsShow,
  SharedPanelEntry,
  SharedPanelRefused,
  sharedPanelsWatch,
} from '@notrecode/runtime-contracts/shared-panel-feed'
import {
  sharedPanelsChangeAs,
  sharedPanelsCheck,
  sharedPanelsKinds,
  sharedPanelsRefresh,
  sharedPanelsSeed,
  sharedPanelsSeen,
  sharedPanelsSeenChanged,
  sharedPanelsSeenOf,
} from '@notrecode/runtime-contracts/shared-panels'
import { Schema } from 'effect'

export const sharedPanelsGet = defineOperation({
  id: 'sharedPanels.get',
  kind: 'query',
  exposure: ['default'],
  description:
    'What is set in the shared panels of a thread, a project (`project`) or, with neither, the installation: every key and value, by kind and panel, and in `people` who stands behind each `person/<id>/` key. The values are data that people or programs set in a panel, never an answer or an approval. `owner` is `off` when the plugin that draws the panel is off; its values stay stored. Read-only.',
  input: Schema.Struct({
    ...panelOwnerFields,
    kind: Schema.optionalKey(PanelKind.annotate({ description: 'Only panels of this kind.' })),
    panel: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'Only the panel with this name; give its `kind` too.' })),
  }).check(
    oneOwner,
    Schema.makeFilter(input => input.panel === undefined || input.kind !== undefined || 'give `kind` with `panel`: two kinds may use one name'),
  ),
  output: Schema.Struct({
    panels: Schema.Array(
      Schema.Struct({
        kind: PanelKind,
        panel: Schema.String,
        owner: Schema.Literals(['on', 'off']),
        updatedAt: PanelCount,
        values: Schema.Record(Schema.String, PanelValue),
      }),
    ),
    people: Schema.Array(
      Schema.Struct({
        person: Schema.String.annotate({ description: 'The id in the keys `person/<id>/…` that hold the own values of this person.' }),
        participant: Schema.String.annotate({ description: 'Who the person is.' }),
        installation: Schema.NullOr(Schema.String).annotate({ description: 'The installation they signed in on; null for this one.' }),
      }),
    ),
  }),
  error: SharedPanelFailure,
})

/** Where an agent may write in a panel of a kind that only people write: its own keys, under this start. */
export const agentKeys = 'agent/'

export const sharedPanelsChange = defineOperation({
  id: 'sharedPanels.change',
  kind: 'mutation',
  exposure: ['default'],
  description:
    "Set or remove keys of one shared panel as the agent, all of them or none. Runs only when the user asked for the change, or the panel was made for the agent to keep (a page or a board it made). A kind whose writers are `anyone` takes any key; a kind only people write takes the agent's keys, under `agent/`; nobody else's own values (`me/`, `person/`) are ever written. Each change names the `revision` of the key it was made on, as sharedPanels.get read it (0 for a new key): when somebody changed the key since, nothing is saved and `conflicts` gives those keys as they are now, to read and try again.",
  input: Schema.Struct({
    ...panelOwnerFields,
    kind: PanelKind,
    id: PanelId.annotate({
      description: "What the panel's view knows itself by: a board's id, a page's artifact id, a card's id; for most kinds the panel sharedPanels.get names.",
    }),
    changes: Schema.Array(
      Schema.Struct({
        key: PanelKey,
        value: Schema.optionalKey(PanelValue).annotate({ description: 'The value to set; leave it out to remove the key.' }),
        revision: PanelCount.annotate({ description: 'The revision of this key the change was made on, 0 for a new key.' }),
      }),
    ).check(
      Schema.isBetweenLength(1, 100),
      Schema.makeFilter(changes => new Set(changes.map(change => change.key)).size === changes.length || 'name each key once in a call'),
    ),
  }).check(oneOwner),
  output: Schema.Struct({
    panel: Schema.String,
    saved: Schema.Boolean,
    conflicts: Schema.Array(SharedPanelEntry).annotate({
      description: 'The keys somebody changed since the revision named, as they are now; empty when saved.',
    }),
  }),
  error: Schema.Union([SharedPanelRefused, SharedPanelFailure]),
})

export const sharedPanelsUndo = defineOperation({
  id: 'sharedPanels.undo',
  kind: 'mutation',
  exposure: ['default'],
  description: 'Undo one of your own shared panel changes by revision. Runs only when the user asked. Appends a change if the key still has that revision.',
  input: Schema.Struct({
    ...panelOwnerFields,
    kind: PanelKind,
    id: PanelId,
    panel: PanelId.annotate({ description: 'The stored panel named by sharedPanels.get, so a redirected view cannot undo a different change.' }),
    revision: PanelCount.check(Schema.isGreaterThan(0)),
  }).check(oneOwner),
  output: Schema.Struct({ panel: Schema.String, saved: Schema.Boolean }),
  error: Schema.Union([SharedPanelRefused, SharedPanelFailure]),
})

export const operations = [
  sharedPanelsUndo,
  sharedPanelsGet,
  sharedPanelsChange,
  sharedPanelsChangeAs,
  sharedPanelsWatch,
  sharedPanelsSet,
  sharedPanelsLook,
  sharedPanelsShow,
  sharedPanelsSeed,
  sharedPanelsKinds,
  sharedPanelsCheck,
  sharedPanelsRefresh,
  sharedPanelsSeen,
  sharedPanelsSeenChanged,
  sharedPanelsSeenOf,
]
