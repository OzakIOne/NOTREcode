import { contributionPoint } from '@notrecode/runtime-contracts/contributions'
import { Option, Schema } from 'effect'

/**
 * What a plugin declares about the operations of its own that carry an owner (multiplayer M7, D4; plan 37 C7). The
 * guards in `access.ts` used to name the comments plugin's operations by hand, to read their input as an owner — a
 * thread, a project or the installation — instead of a thread. A plugin now declares them as data: which of its
 * operations carry an owner, and which of them lists, adds and watches what people said about one.
 *
 * The point is this plugin's (`ownerTargets`); a package's built-in entry offers its declaration to it
 * (`BuiltinPlugin.offers`, whether that entry is on or off) and `./builtin.ts` reads the offers in its own setup. Keyed by
 * id, as every contribution point is, so the offering package writes the id beside its operations and imports none of
 * this plugin's code, and members names no operation of a plugin it does not own. A composition that offers nothing keeps
 * the plain guard: every guarded operation is read for the thread it names.
 */
export const OwnerTarget = Schema.Struct({
  /**
   * The operations whose input names one owner: a `thread`, a `project`, or neither for the installation's. A call naming
   * no thread and no project is the installation's, which only its owners reach.
   */
  operations: Schema.NonEmptyArray(Schema.NonEmptyString),
  /** The operation that lists what people said about an owner (`comments.list`). */
  list: Schema.NonEmptyString,
  /** The operation that adds one (`comments.add`): its right decides whether a page offers Comment at all. */
  add: Schema.NonEmptyString,
  /** The operation that watches an owner's own (`comments.watch`). */
  watch: Schema.NonEmptyString,
})
export type OwnerTarget = typeof OwnerTarget.Type

/**
 * The point a plugin package offers its declarations to, by this id: the offering package writes it beside its own
 * operations (`contributionPoint('members.owner-targets').offer(declaration)`) and imports none of this plugin's code.
 */
export const ownerTargets = contributionPoint<unknown>('members.owner-targets')

const decodeOwnerTarget = Schema.decodeUnknownOption(OwnerTarget)

/**
 * The declarations the offers hold, dropped when they do not read as one: what another package offers is data, decided
 * here on this schema and never on that package's typing.
 */
export const ownerTargetsOffered = (offered: ReadonlyArray<unknown>): ReadonlyArray<OwnerTarget> =>
  offered.flatMap(value => Option.toArray(decodeOwnerTarget(value)))

/** The declarations as the guards read them. */
export interface OwnerTargets {
  /** The declaration naming this operation among its own, when a plugin declared it. */
  readonly of: (operation: string) => OwnerTarget | undefined
  /** Every operation that lists what people said about an owner: a guest reads who wrote in its thread through them. */
  readonly lists: ReadonlyArray<string>
}

/** The declarations, indexed by operation. */
export const ownerTargetsOf = (declared: ReadonlyArray<OwnerTarget>): OwnerTargets => {
  const byOperation = new Map(declared.flatMap(target => target.operations.map(operation => [operation, target] as const)))

  return {
    of: operation => byOperation.get(operation),
    lists: [...new Set(declared.map(target => target.list))],
  }
}
