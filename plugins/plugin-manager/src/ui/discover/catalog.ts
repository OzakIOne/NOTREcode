import { Schema } from 'effect'

/**
 * The shared presentation contract: what the catalog says, and what the profile builder edits. Two consumers read it —
 * the docs profile builder (whose model lives in `builder.ts`) and the in-app Discover view — so neither imports `docs/`
 * and nothing here touches the network, the file system or the setup server.
 */

/** A JSON value as a setting, a preset or an export document holds it. */
export type JsonValue = null | boolean | number | string | ReadonlyArray<JsonValue> | { readonly [key: string]: JsonValue }

/** How the builder edits a setting: a switch, a choice, a bounded number, free text, or raw JSON it does not model. */
type SettingControl =
  | { readonly _tag: 'Boolean' }
  | { readonly _tag: 'Choice'; readonly choices: ReadonlyArray<string> }
  | { readonly _tag: 'Number'; readonly integer: boolean; readonly minimum: number | null; readonly maximum: number | null }
  | { readonly _tag: 'Text' }
  | { readonly _tag: 'Json' }

/** One setting of one built-in, as `catalog.json` describes it. */
export interface CatalogSetting {
  readonly key: string
  readonly path: ReadonlyArray<string>
  readonly description: string
  readonly scopes: ReadonlyArray<string>
  readonly apply: string
  readonly secret: boolean
  readonly default: JsonValue
  readonly env: string | null
  readonly control: SettingControl
}

/** One built-in, as `catalog.json` describes it. */
export interface CatalogPlugin {
  readonly id: string
  readonly description: string
  readonly version: string | null
  readonly enabledByDefault: boolean
  readonly permissions: ReadonlyArray<string>
  readonly settings: ReadonlyArray<CatalogSetting>
}

/** A built-in starting point: the switches it flips against the defaults. */
export interface CatalogPreset {
  readonly name: string
  readonly description: string
  readonly enables: ReadonlyArray<string>
  readonly disables: ReadonlyArray<string>
}

/** `catalog.json`: every built-in as the real `notre` serves it. */
export interface CatalogData {
  readonly plugins: ReadonlyArray<CatalogPlugin>
  readonly presets: ReadonlyArray<CatalogPreset>
}

/** Where a fact came from: the catalog page, or the plugin's own `features.json`. */
const MediaSource = Schema.Literals(['catalog-page', 'features-json'])

/** The kinds of proof a feature may cite: a check to point at, a recording, a screenshot pair, or a debt row. */
const ProofKind = Schema.Literals(['scene', 'system', 'unit', 'cli', 'screenshot', 'periodic', 'debt'])

/** What an entry may still be missing; every value here is a label the UI shows, never a guess. */
export const MissingMetadata = Schema.Literals(['catalog-page', 'features-json', 'description', 'version', 'operations', 'settings', 'features', 'evidence'])

/** A desktop/phone image pair; `phone` is null for a half pair, which the UI labels instead of hiding. */
const DiscoverScreenshot = Schema.Struct({
  desktop: Schema.String,
  phone: Schema.NullOr(Schema.String),
  namedBy: Schema.Array(MediaSource),
})

/**
 * One recorded CLI session. `ansi` marks output with terminal colour, which the UI shows as sanitized text; `json`
 * marks a session recorded as JSON, shown as formatted text and never replayed as a program.
 */
const DiscoverRecording = Schema.Struct({ file: Schema.String, ansi: Schema.Boolean, json: Schema.Boolean })

/** One proof entry of a feature: a file (or the debt id) and, for a test, the test name it points at. */
const DiscoverProof = Schema.Struct({
  kind: ProofKind,
  file: Schema.NullOr(Schema.String),
  test: Schema.NullOr(Schema.String),
  debt: Schema.NullOr(Schema.String),
  recording: Schema.NullOr(Schema.String),
})

/** One feature as the plugin declares it: the user-facing line, its channels, what it needs, its proof. */
export const DiscoverFeature = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  surfaces: Schema.Array(Schema.String),
  operations: Schema.Array(Schema.String),
  settings: Schema.Array(Schema.String),
  requirements: Schema.Struct({
    permissions: Schema.Array(Schema.String),
    programs: Schema.Array(Schema.String),
    accounts: Schema.Array(Schema.String),
    keys: Schema.Array(Schema.String),
  }),
  proof: Schema.Array(DiscoverProof),
  missing: Schema.Array(MissingMetadata),
})

/** One catalog entry: the built-in itself plus what its page and feature declarations say about it. */
export const DiscoverEntry = Schema.Struct({
  id: Schema.String,
  source: Schema.Literal('builtin'),
  description: Schema.NullOr(Schema.String),
  pitch: Schema.NullOr(Schema.String),
  readme: Schema.NullOr(Schema.String),
  version: Schema.NullOr(Schema.String),
  enabledByDefault: Schema.Boolean,
  permissions: Schema.Array(Schema.String),
  operations: Schema.Array(Schema.String),
  settings: Schema.Array(Schema.String),
  keySettings: Schema.Array(Schema.Struct({ key: Schema.String, text: Schema.String })),
  useCases: Schema.Array(Schema.String),
  screenshots: Schema.Array(DiscoverScreenshot),
  recordings: Schema.Array(DiscoverRecording),
  features: Schema.Array(DiscoverFeature),
  featuresSource: Schema.Literals(['declared', 'page-only', 'none']),
  missing: Schema.Array(MissingMetadata),
})

/** One entry of the media inventory: a repository path some page or feature names, and its size on disk. */
const DiscoverMedia = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literals(['screenshot', 'recording']),
  bytes: Schema.Number,
  namedBy: Schema.Array(Schema.String),
})

/**
 * The generated projection this UI renders (`docs/site/src/generated/catalog-projection.json`, produced by
 * `docs/src/catalog-projection.ts`). The version is literal: a projection that bumps it must teach this decoder its
 * new shape in the same change, and a mismatch is reported as "no catalog", never silently half-rendered.
 */
export const DiscoverProjection = Schema.Struct({
  version: Schema.Literal(1),
  entries: Schema.Array(DiscoverEntry),
  media: Schema.Array(DiscoverMedia),
})

export type MissingMetadata = typeof MissingMetadata.Type

export type DiscoverFeature = typeof DiscoverFeature.Type
export type DiscoverEntry = typeof DiscoverEntry.Type
export type DiscoverProjection = typeof DiscoverProjection.Type

/** Why a projection could not be read, with the one thing to do next; never a half-filled catalog. */
export interface ProjectionRefusal {
  readonly message: string
  readonly hint: string
}

/** Decode a projection once, at the boundary: the UI then works on decoded entries only. */
export const decodeProjection = (input: JsonValue): { readonly projection: DiscoverProjection } | { readonly refusal: ProjectionRefusal } => {
  const decoded = Schema.decodeUnknownOption(DiscoverProjection)(input)
  if (decoded._tag === 'Some') return { projection: decoded.value }
  return {
    refusal: {
      message: 'the catalog this page loaded is not the shape it expects',
      hint: 'Rebuild the catalog with `node --run docs:build`, then reload this page.',
    },
  }
}

/** The entry with this id, or undefined: a link to an id nobody knows shows its own "unknown" state. */
export const entryOf = (projection: DiscoverProjection, id: string) => projection.entries.find(entry => entry.id === id)
