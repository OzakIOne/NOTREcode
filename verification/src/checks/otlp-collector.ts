import { Effect, FileSystem, Path } from 'effect'
import { type Check, type CheckContext, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plans/17-verification-debt.md` OB1: the OTLP exporter against a real collector. The unit tests drive a local stub
 * receiver, which proves the wire format and nothing about a collector that other projects also write to; this runs
 * `apps/cli/test/otlp-jaeger.system.test.ts`, which starts a Jaeger all-in-one on loopback ports, exports one scripted
 * turn's spans to it and asks Jaeger's HTTP API for the trace id the local store reported — a span that never left the
 * process is invisible to that query.
 *
 * Jaeger comes from the host, in this order: `NOTRECODE_VERIFY_JAEGER_BIN` (a `jaeger-all-in-one` v1 binary),
 * `jaeger-all-in-one` on PATH (what `nix run nixpkgs#jaeger` leaves there), or `nix build nixpkgs#jaeger` into the store.
 * With none of them the check skips with the reason instead of pretending it ran.
 */

type Jaeger = { readonly _tag: 'Found'; readonly binary: string; readonly from: string } | { readonly _tag: 'Missing'; readonly reason: string }

/** The `jaeger-all-in-one` inside a nix store path, when the build produced one. */
const allInOneOf = (storePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const name of ['jaeger-all-in-one', 'jaeger']) {
      const candidate = path.join(storePath, 'bin', name)
      if (yield* Commands.asCheck(fs.exists(candidate), `could not look for ${candidate}`)) return candidate
    }
    return undefined
  })

const resolveJaeger = (context: CheckContext) =>
  Effect.gen(function* () {
    const named = context.env['NOTRECODE_VERIFY_JAEGER_BIN'] ?? ''
    if (named !== '') return { _tag: 'Found' as const, binary: named, from: 'NOTRECODE_VERIFY_JAEGER_BIN' }
    const onPath = yield* Commands.asCheck(
      Commands.findBinary({ name: 'jaeger-all-in-one', repoRoot: context.repoRoot, env: context.env }),
      'could not look for jaeger-all-in-one on PATH',
    )
    if (onPath !== undefined) return { _tag: 'Found' as const, binary: onPath, from: 'PATH' }
    const nix = yield* Commands.asCheck(Commands.findBinary({ name: 'nix', repoRoot: context.repoRoot, env: context.env }), 'could not look for nix on PATH')
    if (nix === undefined)
      return {
        _tag: 'Missing' as const,
        reason:
          'no Jaeger: set NOTRECODE_VERIFY_JAEGER_BIN to a jaeger-all-in-one binary, or install nix and `nix run nixpkgs#jaeger` (offline here: no nix on PATH)',
      }
    const built = yield* Commands.run({
      command: nix,
      // `--no-link`: the store path is printed, no `result` symlink is left in the repository.
      args: ['build', '--no-link', '--print-out-paths', 'nixpkgs#jaeger'],
      cwd: context.repoRoot,
      timeoutMs: 600_000,
    })
    if (built.exitCode !== 0)
      return {
        _tag: 'Missing' as const,
        reason: `\`nix build nixpkgs#jaeger\` exited ${built.exitCode}: ${Checks.tail(built.stdout, built.stderr, 4)}`,
      }
    const storePath = built.stdout.trim().split('\n').at(-1) ?? ''
    const binary = storePath === '' ? undefined : yield* allInOneOf(storePath)
    if (binary === undefined)
      return { _tag: 'Missing' as const, reason: `\`nix build nixpkgs#jaeger\` printed ${storePath || 'nothing'}, which holds no jaeger-all-in-one` }
    return { _tag: 'Found' as const, binary, from: 'nix build nixpkgs#jaeger' }
  })

export const otlpCollector: Check = {
  id: 'observability/otlp-collector',
  title: 'the OTLP exporter reaches a real Jaeger collector, and the turn comes back by its trace id',
  cost: 'machine',
  ledger: 'OB1',
  requires: {
    binaries: ['pnpm'],
    note: 'Jaeger all-in-one: `nix run nixpkgs#jaeger` (or `nix build nixpkgs#jaeger`), or NOTRECODE_VERIFY_JAEGER_BIN pointing at the binary',
  },
  run: context =>
    Effect.gen(function* () {
      const found: Jaeger = yield* resolveJaeger(context)
      if (found._tag === 'Missing') return Checks.skipped(found.reason)
      const result = yield* Commands.run({
        command: 'pnpm',
        args: ['exec', 'vitest', 'run', 'apps/cli/test/otlp-jaeger.system.test.ts', '--project', 'system'],
        cwd: context.repoRoot,
        env: { NOTRECODE_VERIFY_JAEGER_BIN: found.binary },
        timeoutMs: 300_000,
      })
      if (result.exitCode !== 0) {
        const noTrace = /no trace|answered \d{3} for trace/u.test(`${result.stdout}\n${result.stderr}`)
        return yield* new CheckFailure({
          message: `the OTLP collector run exited ${result.exitCode}${noTrace ? ': the spans reached no collector' : ''}`,
          hint: noTrace
            ? 'The turn ran but Jaeger never saw its trace: check that plugins.builtin.tracing.config.otlp.endpoint points at the collector (`http://127.0.0.1:<port>`, the exporter appends /v1/traces) and that `mao health list` reports no tracing.otlp failure.'
            : 'Run `pnpm exec vitest run apps/cli/test/otlp-jaeger.system.test.ts --project system` with NOTRECODE_VERIFY_JAEGER_BIN set, and read the failure.',
          evidence: Checks.tail(result.stdout, result.stderr),
        })
      }
      yield* Checks.requireThat(/\b1 passed\b/u.test(result.stdout), 'the run did not report the collector test passing', Checks.quote(result.stdout, 12))
      return Checks.passed(
        `one scripted turn's spans reached Jaeger all-in-one (${found.from}) and Jaeger answered the store's trace id with op agent.run, model call and shell run`,
        Checks.quote(result.stdout, 6),
      )
    }),
}
