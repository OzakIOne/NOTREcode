import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Every `node:*` import in the repository, each at an adapter with no Effect equivalent. Adding a line here is a review
 * decision: prefer an Effect platform service.
 */
const adapters = [
  // The rollback proof's preload: a CJS file the test writes and every `mao serve` of the scratch home loads, which kills
  // the successor once the lock or the record names it. `require('fs')` is that child's import, not this file's.
  "apps/cli/test/serve-takeover.system.test.ts: require('fs",
  // The hard bench task set's starting programs: each `fixtures/<task>/test/*.test.js` is the workspace content the eval
  // hands to the agent under test, which edits it, and the task's `node --test` scorer runs it in a child process. The
  // imports are that child's, not this repository's — task data, the same escape as the codemode fixtures below. The
  // files are listed one by one so a new bench task adds its own line instead of widening the rule.
  ...[
    'bench/evals/hard-tasks/fixtures/hard-cache/test/cache.test.js',
    'bench/evals/hard-tasks/fixtures/hard-csv/test/csv.test.js',
    'bench/evals/hard-tasks/fixtures/hard-delegate-review/test/money.test.js',
    'bench/evals/hard-tasks/fixtures/hard-delegate-review/test/parse.test.js',
    'bench/evals/hard-tasks/fixtures/hard-delegate-review/test/queue.test.js',
    'bench/evals/hard-tasks/fixtures/hard-multi-bug/test/a.test.js',
    'bench/evals/hard-tasks/fixtures/hard-multi-bug/test/b.test.js',
    'bench/evals/hard-tasks/fixtures/hard-multi-bug/test/c.test.js',
    'bench/evals/hard-tasks/fixtures/hard-multi-bug/test/d.test.js',
    'bench/evals/hard-tasks/fixtures/hard-multi-bug/test/shared.test.js',
    'bench/evals/hard-tasks/fixtures/hard-plan-then-build/test/piece.test.js',
    'bench/evals/hard-tasks/fixtures/hard-plan-then-build/test/window.test.js',
    'bench/evals/hard-tasks/fixtures/hard-rank-ties/test/rank.test.js',
    'bench/evals/hard-tasks/fixtures/hard-tz-dst/test/day.test.js',
  ].flatMap(file => [`${file}: from 'node:assert/strict`, `${file}: from 'node:test`]),
  // The conformance test's `bare.ts` fixture: this string *is* the plugin source the rule has to reject, so the bare
  // specifier is the subject of the test, not an import this process makes.
  "packages/conformance/test/plugin-checks.test.ts: import('child_process",
  // `enableCompileCache`: the runtime's own V8 compile cache is a Node built-in, and no Effect service compiles a module.
  "packages/host/src/compile-cache.ts: from 'node:module",
  // `FileStamp`: Effect's `FileSystem.Info` has no ctime and keeps mtime in milliseconds; a content memo needs both in nanoseconds.
  "packages/host/src/file-stamp.ts: from 'node:fs/promises",
  // `Host.networkAddresses` and `Host.totalMemory`: no Effect service lists the machine's interfaces or its physical memory; a wildcard bind is reachable at each of them.
  "packages/host/src/node.ts: from 'node:os",
  // `titleProcess`: Linux keeps a process's `comm` in `/proc/self/comm`, the only name a system monitor reads, and no Effect service writes a kernel file.
  "packages/host/src/process-name.ts: from 'node:fs",
  // `NodeHttpServer.make` needs the `node:http` server factory; every Node HTTP server binds through `makeNodeHttpServer`.
  "packages/transport/src/node-server.ts: from 'node:http",
  // The fake `claude` a test spawns replays a recorded capture of the real CLI: a plain child script with no Effect
  // runtime in its process, which reads its capture file and nothing else.
  "plugins/agent-runtimes/test/fixtures/claude-live/fake-claude.mjs: from 'node:fs",
  // The codemode sandbox child: TypeScript stripping and V8 contexts exist only as Node built-ins.
  "plugins/codemode/src/sandbox-runner.ts: from 'node:module",
  "plugins/codemode/src/sandbox-runner.ts: from 'node:vm",
  // The same two escapes, run against both code.run backends (process and psychoscript).
  "plugins/codemode/test/backends.system.test.ts: import('fs",
  "plugins/codemode/test/backends.system.test.ts: from 'net",
  // The sandbox system test's two escapes: a child program's dynamic `import('fs')` and its static `import net from
  // 'net'`, each handed to the wrapper as the thing it must refuse.
  "plugins/codemode/test/sandbox.system.test.ts: import('fs",
  "plugins/codemode/test/sandbox.system.test.ts: from 'net",
  // The confinement probe: the `require('net')` / `require('fs')` lines are the program whose OS policy is measured
  // (dsh-compat, run twice: once under the prefix and once without it).
  "plugins/dsh-compat/test/policy-linux.system.test.ts: require('net",
  "plugins/dsh-compat/test/policy-linux.system.test.ts: require('fs",
  "plugins/dsh-compat/test/policy-linux.system.test.ts: require('net",
  "plugins/dsh-compat/test/policy-linux.system.test.ts: require('fs",
  // The worker's `-e` program counts the entries of the workspace it runs in: `require("fs")` is the child's import.
  'plugins/fleet/test/exec.test.ts: require("fs',
  // The setup test's two `-e` programs write and read `node_modules/.ready` in the snapshot, because an installed
  // dependency is what a setup program exists to produce; `require('fs')` is the child's import, not this file's.
  "plugins/fleet/test/exec.test.ts: require('fs",
  "plugins/fleet/test/exec.test.ts: require('fs",
  // The collect test's `-e` program writes the report and an ordinary file into its run directory: the files it writes
  // are what the collect list reads back, so `require('fs')` is the child's import, not this file's.
  "plugins/fleet/test/exec.test.ts: require('fs",
  // The stream-isolation turn writes `a.txt` and reads it back in its own copy of the snapshot, held open until the test
  // releases it: `require('fs')` is the child's import, not this file's.
  "plugins/fleet/test/stream-isolation.test.ts: require('fs",
  // The Claude live-capture PoC records the real CLI against a loopback HTTP model, in a hand-run script with no Effect
  // runtime: the captures it writes are the fixtures under plugins/agent-runtimes/test/fixtures/claude-live.
  "poc/claude-live-capture/capture.mjs: from 'node:http",
  "poc/claude-live-capture/capture.mjs: from 'node:child_process",
  "poc/claude-live-capture/capture.mjs: from 'node:fs",
  "poc/claude-live-capture/capture.mjs: from 'node:path",
  "poc/claude-live-capture/capture.mjs: from 'node:crypto",
  // The forge PoCs measure the runtime itself, in hand-run scripts with no Effect runtime in the process: GNU time and
  // `/proc` for the paired benchmark, the V8 snapshot API for the snapshot builder, and a CJS script it emits, which
  // reaches its built-ins through `require` (those strings are the emitted program, not this file's own imports).
  "poc/forge-bench/bench.mjs: from 'node:child_process",
  "poc/forge-bench/bench.mjs: from 'node:fs",
  "poc/forge-bench/bench.mjs: from 'node:os",
  "poc/forge-bench/bench.mjs: from 'node:path",
  // Reads the `.cpuprofile` a run leaves behind: this process is the subject, and the profile is the measurement.
  "poc/forge-bench/profile-summary.mjs: from 'node:fs",
  "poc/forge-snapshot/build.ts: from 'node:child_process",
  "poc/forge-snapshot/build.ts: from 'node:fs",
  "poc/forge-snapshot/build.ts: from 'node:module",
  "poc/forge-snapshot/build.ts: from 'node:path",
  "poc/forge-snapshot/build.ts: require('node:v8",
  "poc/forge-snapshot/build.ts: require('node:v8",
  "poc/forge-snapshot/build.ts: require('node:url",
  "poc/forge-snapshot/build.ts: require('node:v8",
  "poc/forge-snapshot/build.ts: require('node:fs",
  "poc/forge-snapshot/build.ts: require('node:v8",
  // The snapshot's entry: `v8.startupSnapshot` is the API under test, and it exists only as a Node built-in.
  "poc/forge-snapshot/entry.ts: from 'node:v8",
  // The read tracer of main-check's recording run wraps the Node fs module itself, which no Effect service can observe,
  // and republishes the wrapped functions to ESM importers through `syncBuiltinESMExports`.
  "tooling/vitest/trace-reads.ts: from 'node:fs",
  "tooling/vitest/trace-reads.ts: from 'node:module",
]

/**
 * Every source file that reads the Node `process` global. `@maocode/host` (`Host`) covers what Effect has no service
 * for; everything else is `Stdio`, `Config` or `effect/process`. Tests and the child scripts they spawn may use it.
 */
const processReaders = [
  // The Host adapter itself.
  'packages/host/src/node.ts',
  // The name every process maocode starts gives itself: `process.title` and, on Linux, `/proc/self/comm`.
  'packages/host/src/process-name.ts',
  // The CLI entry answers `mao --version` from argv before it loads any chunk or Effect runtime (warm start).
  'apps/cli/src/main.ts',
  // The release build spawns the web UI build with the interpreter running it, before any Effect runtime owns that path.
  'apps/cli/web-assets.ts',
  // The web build pins `NODE_ENV=production` around Vite, which decides `isProduction` from that variable and not from
  // `mode`; a test runner's `NODE_ENV=test` would otherwise build a bundle (and a budget) nobody downloads.
  'apps/web/src/build.ts',
  // The supervisor daemon runs itself only when started as `node daemon.ts` (a source checkout); a compiled binary
  // imports it through `mao __supervisor` instead, before any Effect runtime exists.
  'plugins/processes/src/supervisor/daemon.ts',
  // The agent runtimes' keeper runs itself the same way when started as `node keeper-main.ts` from a checkout.
  'plugins/agent-runtimes/src/keeper/keeper-main.ts',
  // The codemode sandbox child talks to its parent over the raw process channel, before any Effect runtime exists.
  'plugins/codemode/src/sandbox-runner.ts',
  // The disk plugin reads the home it measures (`MAOCODE_HOME`, then `HOME`) and the platform that says whether the volume
  // can share bytes between copies. Both are read once while the plugin sets itself up: `Config` needs a provider every
  // embedder and this plugin's own tests would have to carry, and no Effect service knows the platform.
  'plugins/disk/src/plugin.ts',
  // The agent-browser sidecar child reads its profile directory from argv and talks over stdin/stdout, before any Effect
  // runtime exists; the supervisor that spawns it is a normal Effect service.
  'plugins/agent-browser/src/sidecar.ts',
  // The DSH compatibility child: reads its spec path from argv and exits after `--describe`, before any Effect runtime exists.
  'plugins/dsh-compat/src/runner.ts',
  // The leak globalSetup points TMPDIR at this run's own temporary root in vitest's main process, before any worker or
  // child exists to inherit it: Effect reads the environment (`Config`) but has no way to set it.
  'tooling/test-leaks/global.ts',
  // `tooling/test-remote/worker.sh` spawns this child once per shard to build the argv vitest runs under, before any Effect
  // runtime exists: it reads the found tool paths from argv, prints the words NUL-separated and the shard report's note on stderr.
  'tooling/test-remote/worker.ts',
  // The x64 fallback check hands `node -p process.arch` to the x64 child it spawns: the arch it prints is the child's,
  // and this source reads no `process` global of its own.
  'verification/src/checks/assist-x64.ts',
  // A hand-run bus bench takes its event count and `--json` from `argv`, before any Effect runtime exists; every layer it
  // measures runs through Effect services.
  'plugins/events-bus/bench/append-breakdown.ts',
  // The follow bench takes its follower count and window from `argv` and reads its own CPU time: the process it measures
  // is the one it lives in, and the supervisor it drives runs in a child this number never covers.
  'plugins/processes/bench/follow.ts',
  // Astro loads its config itself, outside any Effect runtime: the site URL and output directory come from the build's environment.
  'docs/site/astro.config.mjs',
  // The test config hands the acceptance run's bundle stamp to its `globalSetup`, which runs in the config's own process
  // (a worker's `env` never reaches it); no Effect runtime exists when the config is evaluated.
  'vitest.config.ts',
  // The memory-growth bench reads its own heap after a forced GC: the runtime under test lives in this process.
  // The psychoscript bench hands its child a script string that reads the module path and program from argv and
  // writes the result to stdout; that child runs plain Node before any Effect runtime, by design of the comparison.
  'bench/psychoscript-codemode/main.ts',
  'bench/memory/growth.ts',
  // Spawns its own `--once` child with the running node (execPath), reads PATH for jj/git and names the host platform.
  'bench/workspace-create/run.ts',
  // Hand-run bench scripts spawn the dev server with the interpreter that runs them; no Effect runtime owns that path.
  'bench/perf-budgets-2026-11-25/thread-switch.ts',
  'bench/perf-budgets-2026-11-25/hmr-surfaces.ts',
  'bench/perf-budgets-2026-11-25/hmr.ts',
  'bench/perf-budgets-2026-11-25/rss.ts',
  // The --hot bench: its arguments and the Node binary it starts `mao serve` with.
  'bench/hmr/serve-hot.ts',
  // The thread-open bench takes its seed size and page from `argv`; it runs through the SDK's own Effect services.
  'bench/thread-open/open.ts',
  // The theme frames bench takes its URL, window and profile from `argv` and asks the GPU on the host's platform; it only
  // drives Playwright and reads a Chromium trace.
  'bench/theme-frames/frames.ts',
  // The payload bench reads its own `argv`, spawns one child per candidate with the interpreter that runs it, and samples
  // its own peak RSS: the process it measures is the one it lives in, which Effect does not model.
  'bench/payload/node.ts',
  'bench/payload/measure.ts',
  // Hand-run bench scripts read their own `argv`, and the two that measure bookkeeping also read the heap the runtime
  // under test lives in, after a forced GC (`node --expose-gc`).
  'bench/perf-hunt/attention-ledger.ts',
  'bench/perf-hunt/code-declarations.ts',
  'bench/perf-hunt/decisions-write.ts',
  'bench/perf-hunt/preset-catalog.ts',
  'bench/perf-hunt/reload-defect-map.ts',
  'bench/perf-hunt/prompt-estimate.ts',
  'bench/perf-hunt/surface-estimate.ts',
  'bench/perf-hunt/tool-schemas.ts',
  'bench/recompute/accounts-refresh.ts',
  'bench/recompute/catalog-sort.ts',
  'bench/recompute/config-get.ts',
  'bench/recompute/config-resolve.ts',
  'bench/recompute/editors-detect.ts',
  'bench/recompute/markdown-parse.ts',
  'bench/recompute/plugins-list.ts',
  'bench/recompute/trust-status.ts',
  'bench/recompute/workspace-changes.ts',
  // The frame bench reads its own heap after a forced GC (`node --expose-gc`), because the heap a frame keeps is what it
  // measures: the runtime under test lives in this process.
  'bench/tui-frame/frame.ts',
  // The page bench spawns the web dev entry with the interpreter that runs it and sets the exit code for a failing run;
  // the page and the timeline it drives run through Effect services and Playwright.
  'bench/web-open/open.ts',
  // The TUI timeline bench takes its message count from `argv`; the timeline it measures is the TUI's own plain function.
  'bench/perf-hunt/tui-timeline.ts',
  // The test-select replay reads its `--from`/`--to` flags from `argv` and sets the exit code when a planted bug slips
  // through; the selector it replays runs through Effect services.
  'bench/test-select/replay.ts',
  // The one-shot bench takes its bundle and run count from `argv` and records its own pid as the starting server's in
  // `served.json`: this process is the "server" whose write lock the commands it times must not wait on.
  'bench/one-shot-behind-writer/main.ts',
  // The agent-browser spike's two hand-run entry scripts print a table and set the exit code for a failing run before any
  // Effect runtime exists in the process; everything they measure runs through Effect services.
  'poc/agent-browser/bench.ts',
  'poc/agent-browser/tasks.ts',
  // The Claude live-capture harness reads its scenario from argv and hands its environment to the CLI it records.
  'poc/claude-live-capture/capture.mjs',
  // The forge PoCs: a hand-run harness that reads its spec path, a snapshot runner that rewrites its own `argv` the way
  // `main` would, and a builder that reads `FORGE_*` while it forges. The process is the thing they measure or reshape.
  'poc/forge-bench/bench.mjs',
  'poc/forge-bench/profile-summary.mjs',
  'poc/forge-snapshot/build.ts',
  'poc/forge-snapshot/entry.ts',
  // The schema-compiler comparison: each worker reads its own `argv` (which variant to measure) and its own heap after a
  // forced GC. It measures this process, so the process global is its subject, not a service it forgot to use.
  'bench/schema-compilers/async-path.ts',
  'bench/schema-compilers/csp.ts',
  'bench/schema-compilers/measure.ts',
  'bench/schema-compilers/run.ts',
  'bench/schema-compilers/worker.ts',
  'bench/schema-compilers/zod-worker.ts',
  // The web frame bench spawns `mao` with this Node's own `execPath` and sets the exit code for a failed run: the
  // process it runs in is what it starts from, not a service it forgot to use.
  'bench/web-frame/frame.ts',
  // The disk walk runs over real roots in its own process, outside any Effect runtime: it takes its roots and file ceiling
  // from the environment and sets the exit code for a failed measurement.
  'bench/disk-walk/measure.ts',
]

/**
 * The host adapters: `@maocode/host` carries what Effect has no service for, and [AGENTS.md](../../../AGENTS.md) names
 * each one so the allowlist above cannot grow undocumented.
 */
const hostAdapters = [
  // `enableCompileCache`: the runtime's own V8 compile cache.
  'packages/host/src/compile-cache.ts',
  // `FileStamp`: a file's change stamp (ctime and mtime in nanoseconds), which Effect's file info lacks.
  'packages/host/src/file-stamp.ts',
  // `Host.networkAddresses` and `Host.totalMemory`: the machine's interfaces and its physical memory.
  'packages/host/src/node.ts',
  // `titleProcess`: a process's own name, written to `/proc/self/comm` on Linux.
  'packages/host/src/process-name.ts',
]

/**
 * Plugin library code that reaches `@effect/platform-node` today. Frozen: the audit moves these behind an entry module,
 * and this list only stops new ones. A plugin's `src/` runs on every host (golden rule 6), so platform-node belongs in
 * the `*-main.ts`, `platform.ts` or `node.ts` module that owns the layers, never in the plugin's core.
 */
const platformNodeReaders = [
  // The LAN carrier's `NodeSocketServer`/`NodeSocket` transport; it should be supplied by the plugin's entry module.
  "plugins/carrier-lan/src/carrier.ts: from '@effect/platform-node/NodeSocketServer",
  "plugins/carrier-lan/src/carrier.ts: from '@effect/platform-node/NodeSocket",
  // The fleet coordinator's WebSocket server, defaulted where a transport should be injected.
  "plugins/fleet/src/coordinator.ts: from '@effect/platform-node/NodeSocketServer",
  // The fleet's `NodeCrypto` default: a runtime service built where the plugin is composed, not at its entry module.
  "plugins/fleet/src/plugin.ts: from '@effect/platform-node/NodeCrypto",
  // The portals plugin's `NodeSocket` client, built inline in the plugin instead of its `node.ts`.
  "plugins/portals/src/plugin.ts: from '@effect/platform-node/NodeSocket",
  // The movable scratch dir's `NodeSocket`, likewise inline.
  "plugins/processes/src/movable-scratch.ts: from '@effect/platform-node/NodeSocket",
  // The supervisor daemon: a process entry module that has not taken a `-main.ts` name yet.
  "plugins/processes/src/supervisor/daemon.ts: from '@effect/platform-node/NodeRuntime",
  "plugins/processes/src/supervisor/daemon.ts: from '@effect/platform-node/NodeServices",
  // A type-only `HttpAgentOptions`: the pinning options of the Node HTTP client leak into a plugin's own source.
  "plugins/web-tools/src/pinned-lookup.ts: from '@effect/platform-node/NodeHttpClient",
]

/**
 * Every import of a native pseudo-terminal binding. A pty has no Effect service (`effect/process` spawns pipes, never a
 * terminal), so the processes supervisor reaches the prebuilt `@lydell/node-pty` (darwin and linux binaries, no build
 * step) through one adapter, loaded only when a terminal starts; nothing else in the repository may load it.
 */
const ptyAdapters = ["plugins/processes/src/supervisor/pty.ts: import('@lydell/node-pty"]

const ptySpecifier = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`](?:@lydell\/)?node-pty(?=["'`])/gu

const sourceFile = /\.(?:[cm]?[jt]s|tsx)$/u
// Static imports and re-exports, dynamic `import()` and `require()`, also inside template strings that become child scripts.
const nodeSpecifier =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`](?:node:[\w/]+|(?:assert|async_hooks|buffer|child_process|cluster|crypto|dgram|dns|events|fs|http|http2|https|inspector|module|net|os|path|perf_hooks|process|querystring|readline|stream|string_decoder|timers|tls|tty|url|util|v8|vm|worker_threads|zlib)(?:\/[\w]+)?(?=["'`]))/gu
// `globalThis.process`, or a bare `process.` member only the Node global has (a child-process handle also has `pid`, `kill`, `stdout`, `exitCode`…).
const processGlobal =
  /\bglobalThis\s*\.\s*process\b|(?<![\w$.])process\s*\.\s*(?:env|argv|execPath|execArgv|platform|arch|versions?|cwd|chdir|exit\b|ppid|on|once|off|addListener|removeListener|listeners|emitWarning|nextTick|hrtime|memoryUsage|uptime|umask|title)\b/u
// The same shapes, for `@effect/platform-node`: static imports and re-exports, dynamic `import()` and `require()`.
const platformNodeSpecifier = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]@effect\/platform-node(?:\/[\w]+)?(?=["'`])/gu
// `worker-main.ts`, `platform.ts`, `node.ts`: the module a plugin composes its Node layers in.
const entryModule = /(?:^|\/)(?:[^/]+-main|platform|node)\.tsx?$/u
// A plugin's library code: `plugins/<plugin>/src/**`, minus those entry modules and the tests beside them.
const pluginLibrarySource = (file: string) => /^plugins\/[^/]+\/src\//u.test(file) && sourceFile.test(file) && !testFile.test(file) && !entryModule.test(file)
// Test files, test helpers and the fixture scripts tests spawn.
const testFile = /(?:^|\/)(?:test|tests|__tests__|fixtures)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/u

const workspaceSources = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
  const files = (yield* fs.glob('**/*', { root, exclude: ['**/node_modules', '**/dist', 'tooling/antislop', 'poc/*/.venv'] })).filter(file =>
    sourceFile.test(file),
  )
  assert.isAbove(files.length, 100, 'the scan reached the workspace sources')
  const read = (file: string) => fs.readFileString(path.join(root, file))
  return { files, read }
})

describe('node:* imports', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('appear only at the listed adapters', () =>
      Effect.gen(function* () {
        const sources = yield* workspaceSources
        const found = yield* Effect.forEach(
          // This file names the allowed imports itself.
          sources.files.filter(file => file !== 'packages/transport/test/no-node-imports.test.ts'),
          file => Effect.map(sources.read(file), text => Array.from(text.matchAll(nodeSpecifier), match => `${file}: ${match[0]}`)),
          { concurrency: 32 },
        )
        assert.deepStrictEqual(found.flat(), adapters)
      }),
    )

    it.effect('a native pty binding loads only at the supervisor pty adapter', () =>
      Effect.gen(function* () {
        const sources = yield* workspaceSources
        const found = yield* Effect.forEach(
          // This file names the allowed imports itself.
          sources.files.filter(file => file !== 'packages/transport/test/no-node-imports.test.ts'),
          file => Effect.map(sources.read(file), text => Array.from(text.matchAll(ptySpecifier), match => `${file}: ${match[0]}`)),
          { concurrency: 32 },
        )
        assert.deepStrictEqual(found.flat(), ptyAdapters)
      }),
    )

    it.effect('plugin library code reaches @effect/platform-node only at the frozen list', () =>
      Effect.gen(function* () {
        const sources = yield* workspaceSources
        const found = yield* Effect.forEach(
          // This file names the allowed imports itself.
          sources.files.filter(file => file !== 'packages/transport/test/no-node-imports.test.ts' && pluginLibrarySource(file)),
          file => Effect.map(sources.read(file), text => Array.from(text.matchAll(platformNodeSpecifier), match => `${file}: ${match[0]}`)),
          { concurrency: 32 },
        )
        assert.deepStrictEqual(found.flat(), platformNodeReaders)
      }),
    )

    it.effect('the host adapters the allowlist carries are named in AGENTS.md', () =>
      Effect.gen(function* () {
        const sources = yield* workspaceSources
        const agents = yield* sources.read('AGENTS.md')
        const start = agents.indexOf('## Effect')
        const end = agents.indexOf('## Toolchain')
        assert.isAbove(start, 0, 'AGENTS.md has an Effect section')
        assert.isAbove(end, start, 'the Effect section ends at the Toolchain section')
        const effect = agents.slice(start, end)
        const listed = [
          ...new Set([...adapters, ...processReaders].map(entry => entry.split(':')[0] ?? entry).filter(file => file.startsWith('packages/host/src/'))),
        ]
        assert.deepStrictEqual(listed, hostAdapters, 'every host adapter in the allowlist is in `hostAdapters`')
        assert.deepStrictEqual(
          hostAdapters.filter(adapter => !effect.includes(adapter)),
          [],
          'AGENTS.md Effect rule 5 names every host adapter, so the allowlist cannot grow undocumented',
        )
      }),
    )

    it('the platform-node pattern sees an import, a dynamic import and a require', () => {
      const flagged = [
        "import * as NodeSocket from '@effect/platform-node/NodeSocket'",
        "import type { HttpAgentOptions } from '@effect/platform-node/NodeHttpClient'",
        "const socket = await import('@effect/platform-node/NodeSocketServer')",
        'const runtime = require("@effect/platform-node/NodeRuntime")',
      ]
      const allowed = [
        "// Defaults to `@effect/platform-node`'s WebSocket server.",
        "import * as Host from '@maocode/host'",
        "import { NodeSocket } from './node.ts'",
      ]
      assert.deepStrictEqual(
        flagged.filter(text => text.match(platformNodeSpecifier) === null),
        [],
      )
      assert.deepStrictEqual(
        allowed.filter(text => text.match(platformNodeSpecifier) !== null),
        [],
      )
    })

    it.effect('the process global is read only at the listed files', () =>
      Effect.gen(function* () {
        const sources = yield* workspaceSources
        const found = yield* Effect.forEach(
          sources.files.filter(file => !testFile.test(file)),
          file => Effect.map(sources.read(file), text => (processGlobal.test(text) ? [file] : [])),
          { concurrency: 32 },
        )
        assert.deepStrictEqual(found.flat().sort(), [...processReaders].sort())
      }),
    )

    it('the process pattern tells the global from a child-process handle', () => {
      const flagged = [
        'globalThis.process.env',
        'process.argv.slice(2)',
        'process.exit(1)',
        'globalThis.process.exitCode = 1',
        "process.on('SIGINT', f)",
        'process.cwd()',
      ]
      const allowed = [
        'handle.process.kill()',
        'process.kill({ killSignal })',
        'process.stdin',
        'process.pid ?? null',
        'record.process.status',
        'process.exitCode.pipe(f)',
      ]
      assert.deepStrictEqual(
        flagged.filter(text => !processGlobal.test(text)),
        [],
      )
      assert.deepStrictEqual(
        allowed.filter(text => processGlobal.test(text)),
        [],
      )
    })

    it('the import pattern sees a bare built-in, not only a `node:` name', () => {
      const flagged = [`node -p 'require("os").arch()'`, "import { readFileSync } from 'fs'", "const vm = require('vm')", "await import('node:path')"]
      const allowed = ["import { readFile } from './fs.ts'", 'process.arch', "from '@maocode/host'"]
      assert.deepStrictEqual(
        flagged.filter(text => text.match(nodeSpecifier) === null),
        [],
      )
      assert.deepStrictEqual(
        allowed.filter(text => text.match(nodeSpecifier) !== null),
        [],
      )
    })
  })
})
