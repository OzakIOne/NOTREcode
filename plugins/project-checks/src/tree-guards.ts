/**
 * The `unit` files every selection runs, because they check the tree by reading it — a glob over the sources, a scan of
 * every manifest, a build of the page — and an import edge never shows what they read. Vitest's record names the modules
 * a test file imported, so a change these files would catch selects none of them: on 2026-12-06 twelve of the 27 red
 * files on main were in this list, and every landing gate (which ran the changed files) passed over them.
 *
 * Measured on emi (4 workers): the repository scanners 26 s, the builds 35 s, the long pole. Keep the whole list well
 * under a minute: a slow guard is split or made cheap, not dropped.
 *
 * The two files that bundle the web UI for a budget or a scene check are not here (2026-12-08): Vite reads the page
 * sources, the test process never imports them, so they are selected by `webBuildInputs` in `test-select.ts` when a
 * change touches those sources, and by main-check's whole unit project after every push. As guards they cost the
 * landed gate 43 recorded seconds on every landing that leaves them alone (`results.json`, 84acee08).
 *
 * `*` stays inside one path segment.
 */
export const treeGuards: ReadonlyArray<string> = [
  // Repository scanners.
  'apps/cli/test/bootstrap-imports.test.ts',
  'apps/cli/test/cli-output-inventory.test.ts',
  'apps/cli/test/contract.test.ts',
  'apps/cli/test/core-imports.test.ts',
  'apps/cli/test/exposed-flag-descriptions.test.ts',
  'apps/cli/test/operation-namespaces.test.ts',
  'apps/cli/test/ops-ids.test.ts',
  'apps/cli/test/render-parity.test.ts',
  'apps/web/test/control-radius.test.ts',
  // A layer reading panel params is provided per instance (2026-12-09: a second panel read the first one's params).
  'apps/web/test/island-local-provide.test.ts',
  'apps/web/test/native-title-guard.test.ts',
  'apps/web/test/no-native-select.test.ts',
  'apps/web/test/rail-icons.test.ts',
  'apps/web/test/raw-token-debt.test.ts',
  'apps/web/test/shell-actions.test.ts',
  'apps/web/test/slot-catalog.test.ts',
  'apps/web/test/theme-tokens.test.ts',
  'apps/web/test/vite-optimize-deps.test.ts',
  'packages/kernel/test/hash.test.ts',
  'packages/runtime/test/builtin-imports.test.ts',
  'packages/runtime/test/builtins.test.ts',
  'packages/runtime/test/exposure-groups.test.ts',
  // Every committed profile's plugin switches decode against their built-in Schemas (2026-12-08: a stale key refused the boot).
  'plugins/config/test/alex-profile.test.ts',
  // Every jj spawn in plugins/ and tooling/ carries --no-pager --color=never (owner, 2026-12-07).
  'plugins/project-checks/test/jj-spawn-flags.test.ts',
  // No Markdown file holds a git or jj conflict marker line (2026-12-09: plans/17 landed with one).
  'plugins/project-checks/test/markdown-conflict-markers.test.ts',
  // Every test fleet coordinator takes the test free-disk floor: a tmpfs /tmp is under the production one (2026-12-09).
  'plugins/fleet/test/test-disk-floor.test.ts',
  'packages/transport/test/no-node-imports.test.ts',
  'plugins/ui-kit/test/coverage.test.ts',
  'tooling/agents-md/test/*.test.ts',
  'tooling/capture-freshness/test/*.test.ts',
  'tooling/composition/test/boundary.test.ts',
  'tooling/composition/test/cli-core-gate.test.ts',
  'tooling/composition/test/god-plugins.test.ts',
  'tooling/lint-ratchet/test/rule-paths.test.ts',
  'tooling/obvious/test/hints.test.ts',
  'tooling/obvious/test/settings.test.ts',
  'tooling/plugin-boundaries/test/*.test.ts',
  'tooling/quarantine/test/quarantine.test.ts',
  'tooling/url-state-check/test/url-state-check.test.ts',
  'verification/test/feature-map.test.ts',
  // Builds: the bundler reads the modules, the test process never imports them.
  'apps/cli/test/entry-chunk.test.ts',
  'apps/cli/test/thin-import-graph.test.ts',
  'apps/web/test/boot-preload.test.ts',
  'apps/web/test/styles.test.ts',
  'packages/docklayout/test/bundle-budget.test.ts',
  'packages/sdk/test/browser-bundle-size.test.ts',
]

/** A path name as a matcher: `*` stays inside one path segment, which is the whole of the globbing needed. */
export const segmentPattern = (pattern: string) =>
  new RegExp(
    `^${pattern
      .split('*')
      .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]*')}$`,
  )

const patterns = treeGuards.map(segmentPattern)

/** The tree guards among the files the `unit` project collects: a name it no longer collects is not run. */
export const treeGuardsIn = (universe: ReadonlyArray<string>) => universe.filter(file => patterns.some(pattern => pattern.test(file)))
