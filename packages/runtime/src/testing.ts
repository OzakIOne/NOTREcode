/**
 * Test-only helpers for a boot that stands in for the tooling a default installation ships.
 *
 * The landing queue ships on, and `requires.plugins` is a dependency: enabling it turns on `workspace`, which turns on
 * `tools` (approvals, the file and shell tools, the workspace records). A test that mounts its own stand-in for any of
 * that — a fixture `workspace.root`, an approval policy with its own mode, a placeholder `landing.enqueue`, a scratch
 * directory for the checks it declares — would then have two implementations of the same operation, and the whole
 * generation is rejected (`ImplConflict`, `DuplicateOperation`). Leave all three out instead of one.
 */

/** The entries the landing queue drags in: the queue, the workspace it lands from, and the tools it scopes. */
const toolingBuiltins: ReadonlyArray<string> = ['integration-queue', 'workspace', 'tools']

/**
 * `entries` without `toolingBuiltins`: what a test's own boot filters the distribution through before it appends its
 * stand-ins (`builtins: distribution => [...withoutToolingBuiltins(distribution), …]`).
 */
export const withoutToolingBuiltins = <Entry extends { readonly id: string }>(entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> =>
  entries.filter(entry => !toolingBuiltins.includes(entry.id))
