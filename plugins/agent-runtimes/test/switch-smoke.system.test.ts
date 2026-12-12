import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ChildProcess } from 'effect/process'
import { Effect, FileSystem, Option, Path, Schema, Stream, type Scope } from 'effect'

/**
 * CC2 (VISION 3.2): one thread through two official CLIs — Claude Code, then Codex, then Claude Code again — proving
 * that a thread keeps one conversation across two adapters, that the second adapter answers from what the thread
 * carries, and that each CLI resumes its own session and never the other's.
 *
 * The live round trip is the operator's: `NOTRECODE_SMOKE_SWITCH=1` with both provider opt-ins and a scratch workspace
 * (the `smoke.ts` header names them). This file runs the smoke entry the way a person runs it, and the environment is
 * the whole environment, so no ambient `NOTRECODE_SMOKE_CLAUDE=1` on the machine can turn a test into a paid turn.
 *
 * What the fixtures prove and what they cannot: the CLIs here are `test/fixtures/fake-cli.mjs` behind two shims named
 * `claude` and `codex`, so the boot, the two runtimes, the one thread, the three runs, the session markers and the
 * receipt are the real ones. A fixture has no conversation memory, so it cannot answer from context: the boolean
 * `codexAnsweredMarker` is the one check only a live run can flip, and it is asserted here as the report of that fact.
 */

const smoke = new URL('./smoke.ts', import.meta.url)
const fakeCli = new URL('./fixtures/fake-cli.mjs', import.meta.url)

/** The one line the combined mode prints: what it checked, the public versions, the run states. Never a transcript. */
const Receipt = Schema.Struct({
  mode: Schema.Literal('switch'),
  thread: Schema.String,
  versions: Schema.Struct({ 'claude-code': Schema.NullOr(Schema.String), codex: Schema.NullOr(Schema.String) }),
  runs: Schema.Array(Schema.Struct({ agent: Schema.String, state: Schema.String })),
  checks: Schema.Struct({
    scratchWorkspace: Schema.Boolean,
    oneThread: Schema.Boolean,
    threeCompletedRuns: Schema.Boolean,
    handoffMarkerPosted: Schema.Boolean,
    codexAnsweredMarker: Schema.Boolean,
    claudeResumedOwnSession: Schema.Boolean,
  }),
  failed: Schema.Array(Schema.String),
  ok: Schema.Boolean,
})
type Receipt = typeof Receipt.Type
const decodeReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(Receipt))

interface Ran {
  readonly stdout: string
  readonly stderr: string
  readonly code: number
}

interface Dirs {
  readonly root: string
  readonly home: string
  readonly workspace: string
  readonly claude: string
  readonly codex: string
}

/** A scratch installation home and workspace, plus the two shims the smoke resolves through its binary variables. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-switch-smoke-' })
  const home = path.join(root, 'home')
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(workspace, { recursive: true })
  const cli = yield* path.fromFileUrl(fakeCli)
  /**
   * The recorded fixture as an executable named the way the smoke resolves a CLI: `--fake-codex` is the fixture's own
   * switch for the Codex event stream, and `"$@"` carries the protocol's flags through to it unchanged.
   */
  const shim = (name: string, extra: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const file = path.join(root, name)
      const line = extra.map(argument => ` "${argument}"`).join('')
      yield* fs.writeFileString(file, `#!/bin/sh\nexec "${process.execPath}" "${cli}"${line} "$@"\n`)
      yield* fs.chmod(file, 0o755)
      return file
    })
  return { root, home, workspace, claude: yield* shim('claude', []), codex: yield* shim('codex', ['--fake-codex']) }
})

/**
 * The smoke entry on the scratch home. `extendEnv: false` is the isolation: the child sees these variables and no
 * others, so an ambient provider opt-in, a key or a `NOTRECODE_HOME` from the operator's shell reaches no turn.
 */
const run = (dirs: Dirs, env: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const entry = yield* path.fromFileUrl(smoke)
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* ChildProcess.make(process.execPath, [entry], {
          cwd: dirs.workspace,
          env: { PATH: process.env['PATH'] ?? '', HOME: dirs.home, TMPDIR: dirs.root, NO_COLOR: '1', ...env },
          extendEnv: false,
          stdin: 'ignore',
          killSignal: 'SIGTERM',
          forceKillAfter: '10 seconds',
        })
        const [stdout, stderr] = yield* Effect.all(
          [child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.stderr.pipe(Stream.decodeText(), Stream.mkString)],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, code: Number(yield* child.exitCode) } satisfies Ran
      }),
    )
  })

/** The whole output of one run: the refusal may be printed on either stream. */
const said = (ran: Ran) => `${ran.stdout}${ran.stderr}`

/** Every receipt line among the run's output: the combined mode prints exactly one, and none when it refused. */
const receipts = (ran: Ran): ReadonlyArray<Receipt> => ran.stdout.split('\n').flatMap(line => Option.toArray(decodeReceipt(line.trim())))

const receiptOf = (ran: Ran): Receipt => {
  const [receipt] = receipts(ran)
  if (receipt === undefined) throw new Error(`the combined mode printed no receipt:\n${said(ran)}`)
  return receipt
}

/** Three CLI processes and a kernel boot: the budget is the machine, not the claim. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

describe.concurrent('the combined same-thread smoke mode', () => {
  live(
    'refuses to start a runtime without both provider opt-ins and an explicit scratch workspace',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const binaries = { NOTRECODE_CLAUDE_BIN: dirs.claude, NOTRECODE_CODEX_BIN: dirs.codex }

        // Consent is two subscriptions: without both opt-ins the combined mode must refuse rather than run one CLI.
        const noConsent = yield* run(dirs, { NOTRECODE_SMOKE_SWITCH: '1', ...binaries })
        assert.notStrictEqual(noConsent.code, 0, `the combined mode refused nothing:\n${said(noConsent)}`)
        assert.include(said(noConsent), 'Refused', 'the refusal says it is a refusal')
        assert.include(said(noConsent), 'NOTRECODE_SMOKE_CLAUDE=1', 'the refusal names the consent it needs')
        assert.include(said(noConsent), 'NOTRECODE_SMOKE_CODEX=1', 'the refusal names both providers')
        assert.notInclude(said(noConsent), 'Skipped:', 'the combined mode never falls back to the two single-provider turns')
        assert.deepStrictEqual(receipts(noConsent), [], 'nothing booted: no receipt is printed')

        // A repository of somebody's work is not a scratch workspace: the round trip runs only where it was told to.
        const noWorkspace = yield* run(dirs, { NOTRECODE_SMOKE_SWITCH: '1', NOTRECODE_SMOKE_CLAUDE: '1', NOTRECODE_SMOKE_CODEX: '1', ...binaries })
        assert.notStrictEqual(noWorkspace.code, 0, `the combined mode ran without a workspace:\n${said(noWorkspace)}`)
        assert.include(said(noWorkspace), 'Refused', 'the refusal says it is a refusal')
        assert.include(said(noWorkspace), 'NOTRECODE_SMOKE_WORKSPACE', 'the refusal names the workspace it needs')
        assert.notInclude(noWorkspace.stdout, '"mode":"switch"', 'nothing ran: no receipt is printed')
      }),
    30_000,
  )

  live(
    'reports one thread, three completed runs and each CLI its own session through the recorded fixtures',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const ran = yield* run(dirs, {
          NOTRECODE_SMOKE_SWITCH: '1',
          NOTRECODE_SMOKE_CLAUDE: '1',
          NOTRECODE_SMOKE_CODEX: '1',
          NOTRECODE_SMOKE_WORKSPACE: dirs.workspace,
          NOTRECODE_CLAUDE_BIN: dirs.claude,
          NOTRECODE_CODEX_BIN: dirs.codex,
        })
        const receipt = receiptOf(ran)

        // One thread, three runs, in the order the round trip asks for: Claude Code, Codex, Claude Code again.
        assert.isNotEmpty(receipt.thread, 'the round trip names the thread it used')
        assert.deepStrictEqual(
          receipt.runs,
          [
            { agent: 'claude-code', state: 'completed' },
            { agent: 'codex', state: 'completed' },
            { agent: 'claude-code', state: 'completed' },
          ],
          `the three runs of one thread:\n${ran.stdout}`,
        )
        assert.isTrue(receipt.checks.scratchWorkspace, 'the scratch workspace it was given is the one it ran in')
        assert.isTrue(receipt.checks.oneThread, 'the installation holds one thread, the one all three runs used')
        assert.isTrue(receipt.checks.threeCompletedRuns, 'each runtime answered once, as itself, on that thread')
        assert.isTrue(receipt.checks.handoffMarkerPosted, 'the first turn posted the handoff token into the thread')
        assert.isTrue(receipt.checks.claudeResumedOwnSession, "Claude Code resumed Claude Code's session, not Codex's")
        // The fixture echoes the prompt it was handed, and that prompt is the thread: the marker can only reach the Codex
        // answer through the context the adapter passed it. That a model reads that context is the live run's claim.
        assert.isTrue(receipt.checks.codexAnsweredMarker, 'the Codex turn was handed the thread the first turn wrote into')
        assert.deepStrictEqual(receipt.failed, [], 'every check of the round trip held')
        assert.isTrue(receipt.ok, 'the receipt reports the round trip it proved')
        assert.strictEqual(ran.code, 0, 'and a script can take a held round trip as a pass')

        // The receipt carries booleans, versions and states: no prompt, no answer, no profile and no workspace path.
        assert.notInclude(ran.stdout, 'prompt:', 'the transcript stays out of the report')
        assert.notInclude(said(ran), dirs.workspace, 'the workspace path stays out of the report')
        assert.notInclude(said(ran), dirs.home, 'no installation or profile path is printed')
      }),
    90_000,
  )
})
