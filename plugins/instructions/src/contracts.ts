import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const InstructionScope = Schema.Literals(['global', 'project', 'directory'])
export type InstructionScope = typeof InstructionScope.Type

/** Why a document was considered. Imports inherit the scope of the document that imported them. */
export const InstructionReason = Schema.Union([
  /** Found in a configured global root (the platform config directory, `~/.dsh`, …). */
  Schema.TaggedStruct('GlobalRoot', { root: Schema.String }),
  /** Named one by one in `instructions.userFiles`: a person's own contract, kept where another harness writes it. */
  Schema.TaggedStruct('UserFile', { file: Schema.String }),
  /** In a directory on the path from the workspace root down to `cwd`. */
  Schema.TaggedStruct('Ancestor', { directory: Schema.String, cwd: Schema.String }),
  /** In a directory between the workspace root and a touched path, below or beside `cwd`. */
  Schema.TaggedStruct('Nested', { directory: Schema.String, touched: Schema.String }),
  /** Referenced as `@path` by another document; `depth` counts hops from the first non-imported document. */
  Schema.TaggedStruct('Imported', { by: Schema.String, depth: Count }),
])
export type InstructionReason = typeof InstructionReason.Type

/** The touched path and pattern that made an `applyTo` rule apply. */
export const InstructionMatch = Schema.Struct({ pattern: Schema.String, path: Schema.String })
export type InstructionMatch = typeof InstructionMatch.Type

export const InstructionDocument = Schema.Struct({
  path: Schema.String,
  scope: InstructionScope,
  /** The body, without frontmatter. `@path` references stay in the text; the imported files follow as documents. */
  content: Schema.String,
  reason: InstructionReason,
  /** Present when the document carries `applyTo` patterns; `matched` then names the path that selected it. */
  applyTo: Schema.optionalKey(Schema.Array(Schema.String)),
  matched: Schema.optionalKey(InstructionMatch),
  /** Content hash, for change detection by callers. Not a security digest. */
  hash: Schema.String,
})
export type InstructionDocument = typeof InstructionDocument.Type

export const ResolveInput = Schema.Struct({
  /** Absolute directory the work happens in. */
  cwd: Schema.String,
  /** Files read or written so far, absolute or relative to `cwd`. They select nested instructions and `applyTo` rules. */
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Where the upward walk stops. Defaults to the nearest ancestor of `cwd` holding a workspace marker (`.jj`, `.git`), else `cwd`. */
  workspaceRoot: Schema.optionalKey(Schema.String),
})
export type ResolveInput = typeof ResolveInput.Type

const ResolveOutput = Schema.Struct({
  workspaceRoot: Schema.String,
  /** Outermost first: global roots, then the workspace root down to `cwd`, then nested directories by depth. Imports follow their importer. */
  documents: Schema.Array(InstructionDocument),
})

const InstructionStatus = Schema.Union([
  Schema.TaggedStruct('Loaded', {}),
  /** Has `applyTo` patterns and no touched path matched them. */
  Schema.TaggedStruct('NotApplicable', {}),
  /** Exists or was referenced but did not load; `recovery` says what to change. */
  Schema.TaggedStruct('Skipped', { problem: Schema.String, recovery: Schema.String }),
])

export const InstructionEntry = Schema.Struct({
  path: Schema.String,
  scope: InstructionScope,
  reason: InstructionReason,
  status: InstructionStatus,
  applyTo: Schema.optionalKey(Schema.Array(Schema.String)),
  alwaysApply: Schema.optionalKey(Schema.Boolean),
  description: Schema.optionalKey(Schema.String),
  matched: Schema.optionalKey(InstructionMatch),
  hash: Schema.optionalKey(Schema.String),
  bytes: Schema.optionalKey(Count),
  /** True when the parsed file came from the cache instead of a fresh read. */
  fromCache: Schema.optionalKey(Schema.Boolean),
})
export type InstructionEntry = typeof InstructionEntry.Type

const ListOutput = Schema.Struct({
  workspaceRoot: Schema.String,
  /** Every document considered, in resolve order, loaded or not. */
  entries: Schema.Array(InstructionEntry),
  /** Notes that belong to no single entry, such as a cut import cycle. */
  diagnostics: Schema.Array(Schema.String),
})

export class InstructionsError extends Schema.TaggedError<InstructionsError>()('InstructionsError', {
  message: Schema.String,
  /** What to change or do next. */
  hint: Schema.String,
}) {}

export const instructionsResolve = defineOperation({
  id: 'instructions.resolve',
  kind: 'query',
  version: '1',
  description:
    'The instruction files (AGENTS.md, CLAUDE.md, rules) that apply to work in a directory and to the files touched so far, outermost first, with their content and why each loaded.',
  input: ResolveInput,
  output: ResolveOutput,
  error: InstructionsError,
})

export const instructionsList = defineOperation({
  id: 'instructions.list',
  kind: 'query',
  version: '1',
  description:
    'Every instruction file considered for a directory and touched files, without content: loaded, filtered out by applyTo, or skipped with the reason and how to fix it.',
  input: ResolveInput,
  output: ListOutput,
  error: InstructionsError,
})

/** The instruction operations a CLI may call, in one list: what `mao ops list` shows for this plugin. */
export const operations = [instructionsResolve, instructionsList] as const
