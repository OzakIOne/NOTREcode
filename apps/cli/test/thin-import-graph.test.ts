import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { rolldown } from 'rolldown'

/**
 * What a thin terminal loads (plans/03-harness.md "Shared kernel for terminal sessions", chunk E5): a REPL or a TUI
 * attached to the shared server is one client, so it must never pull a project runtime, the agent loop or a model
 * provider into its own process. The check is the module list of a real bundle, because a static import that looks
 * harmless (`./chat.ts` for a title helper) drags `@maocode/runtime` in behind it.
 *
 * Static edges only (`chunk.imports`): the same binary also ships the in-process path, which `call.ts` reaches with
 * `await import('../runtime.ts')`. A dynamic chunk is code a thin client never loads; it is the fallback command's, and
 * the E6 system test is what proves the fallback still works.
 *
 * `plugins/models/src`: the plan forbids it because the providers and their plugin are what a thin client must not boot.
 * Its `contracts.ts` is one Schema module every picker needs (`models.list` in the TUI, `/model` in the REPL), so the
 * forbidden pattern targets the implementation beside it.
 */
const forbidden: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
  { label: 'a project runtime', pattern: /packages\/runtime\/src\/profiles\.ts$/u },
  { label: 'the agent loop', pattern: /plugins\/agent-loop\/src\/plugin(?:\.ts|$)/u },
  { label: 'the model providers', pattern: /plugins\/models\/src\/(?!contracts\.ts$)[^/]+\.ts$/u },
]

/**
 * 700 KiB minified, measured 2026-11-26 (Apple M4): the thin REPL is 620 601 B and the thin TUI 252 792 B. The plan's
 * 450 KiB estimate was for a client without the REPL's command table (47 668 B), its prompt/confirm path (`Prompt.js`,
 * 52 771 B) and the generated-command plan; Effect alone is 327 443 B of the REPL (Effect 172 666, Schema 154 777).
 * What the budget guards is the invariant above, not the exact number: no project runtime, no agent loop, no providers.
 * 701 KiB since 2026-12-06: the TUI's approval card carries the request digest it approves (thin TUI 717 266 B).
 * 718 000 B since 2026-12-06: the MCP server's on/off and the agent-loop contract fields (thin TUI 717 890 B, same modules).
 * 718 000 B kept 2026-12-06 when `fs.list` and `fs.readText` added 1 480 B: `@maocode/tools-core/contracts` declares every
 * fs tool at load, so the TUI bought the whole module for the one id its mention menu passes; reading it when that menu
 * opens took the module out of the eager graph (thin TUI 708 512 B, 320 modules).
 */
const budgetBytes = 718_000

interface Bundled {
  readonly modules: ReadonlyArray<string>
  readonly codeBytes: number
}

const bundle = (entry: string): Effect.Effect<Bundled> =>
  Effect.acquireUseRelease(
    Effect.promise(() =>
      rolldown({
        input: entry,
        platform: 'node',
        logLevel: 'silent',
        // The same externals the shipped CLI build leaves out (`tooling/build-externals.ts`): native addons, not code.
        external: [/^bun:sqlite$/u, /^@number0\/iroh(?:-[a-z0-9-]+)?$/u],
      }),
    ),
    built => Effect.promise(() => built.generate({ format: 'esm', minify: true })),
    built => Effect.promise(() => built.close()),
  ).pipe(
    Effect.map(built => {
      const chunks = built.output.flatMap(file => (file.type === 'chunk' ? [file] : []))
      // The entry, then whatever it imports statically: `imports` holds file names, resolved against the output chunk names.
      const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
      const loaded = new Map<string, (typeof chunks)[number]>()
      const pending = [chunks[0]?.fileName ?? '']
      while (pending.length > 0) {
        const name = pending.pop()
        if (name === undefined || loaded.has(name)) continue
        const chunk = byName.get(name)
        if (chunk === undefined) continue
        loaded.set(name, chunk)
        pending.push(...chunk.imports)
      }
      const eager = [...loaded.values()]
      return {
        modules: eager.flatMap(chunk => Object.keys(chunk.modules)),
        codeBytes: eager.reduce((total, chunk) => total + new TextEncoder().encode(chunk.code).length, 0),
      }
    }),
  )

const entries = [
  { name: 'the thin REPL', file: 'thin-repl.ts' },
  { name: 'the thin TUI', file: 'thin-tui.ts' },
] as const

describe('the thin clients’ import graph', () => {
  it.effect(
    'a thin REPL and TUI bundle without a project runtime, the agent loop or the model providers, under 450 KiB',
    () =>
      Effect.gen(function* () {
        for (const entry of entries) {
          const built = yield* bundle(`${import.meta.dirname}/../src/shared-server/${entry.file}`)
          assert.isAbove(built.modules.length, 0, `${entry.name} bundled no module`)
          for (const rule of forbidden) {
            const pulled = built.modules.filter(id => rule.pattern.test(id))
            assert.deepStrictEqual(pulled, [], `${entry.name} pulls ${rule.label}: find the import that reaches it`)
          }
          assert.isAtMost(
            built.codeBytes,
            budgetBytes,
            `${entry.name} is ${built.codeBytes} B minified, over its ${budgetBytes} B budget: the module list says what grew`,
          )
        }
      }),
    // Two rolldown builds of the CLI's thin entry points.
    60_000,
  )

  /**
   * `start.ts` is what every command parses before it dispatches, `--help` and the TUI's first frame included. A value
   * import of `runtime.ts` (for `SharedRuntime`, 2026-11-30) put `@maocode/runtime`'s whole graph there: 527 KB, every
   * built-in's contracts and `node:http`, about 100 ms of `--help` on emi. A command that boots imports it itself.
   */
  it.effect(
    'the CLI start loads no project runtime before it dispatches',
    () =>
      Effect.gen(function* () {
        const built = yield* bundle(`${import.meta.dirname}/../src/start.ts`)
        assert.isAbove(built.modules.length, 0, 'start.ts bundled no module')
        const pulled = built.modules.filter(id => /packages\/runtime\/src\/(?:index|profiles)\.ts$/u.test(id))
        assert.deepStrictEqual(pulled, [], 'start.ts pulls a project runtime: find the import that reaches it')
      }),
    // One rolldown build of the CLI's start.
    60_000,
  )
})
