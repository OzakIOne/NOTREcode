/**
 * The system files that check the bundled CLI itself, for a change to what builds it. They get the bundle from
 * `@notrecode/cli-testing/served`, which joins the path of `apps/cli/build.ts` from parts, so `system-reach.ts` finds no
 * way from the bundler to them: `bundle-processes.system.test.ts` was red on main for a week and no gate named it
 * (2026-12-30). Following every import of that helper would more than double the after-push list, so the bundler's own
 * files are declared here, and the gate puts these files on that list.
 *
 * The other system files that only use the bundle to start a server stay unlinked.
 */

/** `apps/cli/build.ts` and what it imports by path. Not its generated table of loaders, which changes with the plugins. */
const bundlerFiles: ReadonlyArray<string> = [
  'apps/cli/build-options.ts',
  'apps/cli/build.ts',
  'apps/cli/dist-swap.ts',
  'apps/cli/isolation-child.ts',
  'apps/cli/ui-assets.ts',
  'apps/cli/web-assets.ts',
  'tooling/build-externals.ts',
  'tooling/composition/distribution-entries.ts',
  'tooling/composition/plugin-index-build.ts',
  'tooling/composition/workspace.ts',
]

/** Every `apps/cli/test/bundle-*.system.test.ts` but the two each gate runs anyway (`SYSTEM_ALWAYS`, `land-git.sh`). */
const afterPush: ReadonlyArray<string> = [
  'apps/cli/test/bundle-approved-command-sources.system.test.ts',
  'apps/cli/test/bundle-database-reader.system.test.ts',
  'apps/cli/test/bundle-processes.system.test.ts',
  'apps/cli/test/bundle-serve.system.test.ts',
]

export class BundledCliTests {
  static readonly bundlerFiles = bundlerFiles
  static readonly afterPush = afterPush

  /** The files the run after the push owes this change: none unless the bundler changed, and none the gate already has. */
  static owed(input: { readonly changed: ReadonlyArray<string>; readonly tracked: ReadonlySet<string>; readonly gate: ReadonlySet<string> }) {
    if (!input.changed.some(file => bundlerFiles.includes(file))) return []
    return afterPush.filter(file => input.tracked.has(file) && !input.gate.has(file))
  }
}
