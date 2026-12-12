import { Effect, Option, Schema } from 'effect'
import { type Check, type CheckResult, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `deploy/README.md` Open 1 and `plans/14-gap-audit.md` DP2/DP3/DP12: "no real deploy was run: both stacks import and
 * typecheck under Node, but `alchemy plan/deploy` needs credentials and `scripts/vps-deploy.sh` needs a host. Unverified,
 * including that Alchemy forwards `build.input.treeshake` to its rolldown build as its source says."
 *
 * The user asked for the plan, not the deploy: `alchemy plan` resolves the resources, forwards the build settings and
 * hits the provider's API without creating anything. That is the missing evidence, and it leaves no infrastructure.
 */

interface PlanOptions {
  readonly id: string
  readonly title: string
  readonly config: string
  readonly env: ReadonlyArray<string>
  readonly note: string
  readonly ledger: string
}

const plan = (options: PlanOptions): Check => ({
  id: options.id,
  title: options.title,
  cost: 'machine',
  ledger: options.ledger,
  requires: { env: options.env, binaries: ['pnpm'], note: options.note },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: 'pnpm',
        args: ['exec', 'alchemy', 'plan', '--config', options.config, '--stage', 'verify', '--no-input'],
        cwd: `${context.repoRoot}/deploy`,
        timeoutMs: 300_000,
      })
      yield* Checks.requireThat(
        result.exitCode === 0,
        `alchemy plan exited ${result.exitCode}`,
        `${Checks.tail(result.stdout, result.stderr)}\n→ run: cd deploy && pnpm exec alchemy plan --config ${options.config} --stage verify`,
      )
      yield* Checks.requireThat(
        /plan|create|update|no changes|resources/iu.test(result.stdout),
        'alchemy printed no plan: the stack may not have been resolved',
        Checks.quote(result.stdout, 15),
      )
      return Checks.passed(`alchemy resolved ${options.config} against the provider (plan only)`, Checks.quote(result.stdout, 12))
    }),
})

export const cloudflarePlan = plan({
  id: 'deploy/cloudflare-plan',
  title: 'The Cloudflare stack plans against the real API (Worker, Durable Object, no deploy)',
  config: 'alchemy.cloudflare.ts',
  env: ['CLOUDFLARE_API_TOKEN'],
  note: 'needs a Cloudflare token; `plan` creates nothing',
  ledger: 'D1',
})

export const vpsPlan = plan({
  id: 'deploy/vps-plan',
  title: 'The VPS stack plans against the real host (plan only)',
  config: 'alchemy.vps.ts',
  env: ['NOTRECODE_VPS_HOST'],
  note: 'needs NOTRECODE_VPS_HOST (root@host with SSH access); `plan` creates nothing',
  ledger: 'D2',
})

/**
 * D1's other half. `deploy/cloudflare-plan` resolves the stack without creating anything, and `deploy/README.md` Open 1
 * still said no real deploy had run. The isolated profile (`deploy/wrangler.proof.jsonc`) is deployed by the owner, and
 * this check reads it back through the smoke the deploy ships with (`deploy/src/worker-proof.ts`): `/health` without a
 * bearer, a write refused without one, the marker read out of the Durable Object's own SQLite under `proof-primary`, and
 * `proof-isolation` unable to read it.
 *
 * Two rules shape it. It is read-only by construction: the only command it builds is the smoke, without `--seed`, so it
 * never creates, updates or removes a deployment — the marker is the owner's. And it reaches a deployed origin only when
 * the owner opts in with `NOTRECODE_VERIFY_CLOUDFLARE=1`; the bearer arrives as `NOTRECODE_CF_PROOF_TOKEN`, leaves as the
 * smoke's `NOTRECODE_TOKEN` in the child's environment, and never appears in argv, in the report or in the evidence.
 */

/** The read-only smoke the check runs: `--json`, and never `--seed`. */
const smokeScript = 'deploy/src/worker-proof.ts'

/** The owner's opt-in. Presence is not the gate: the run happens only when this is exactly `1`. */
const gate = 'NOTRECODE_VERIFY_CLOUDFLARE'

/** The origin, the marker id the owner's `--seed` run printed, and the deployment bearer: names only, never values. */
const inputs = ['NOTRECODE_CF_PROOF_URL', 'NOTRECODE_CF_PROOF_THREAD', 'NOTRECODE_CF_PROOF_TOKEN'] as const

/** Every phase a read-only run reports, in the order it proves them: the marker is read back, the seed wrote it. */
const proven = ['health', 'auth', 'probe', 'marker', 'isolation'] as const

/** One line of the smoke's own report (`deploy/src/worker-proof.ts --json`). */
const ProofPhase = Schema.Struct({
  phase: Schema.Literals(['setup', 'health', 'auth', 'probe', 'seed', 'marker', 'isolation']),
  status: Schema.Literals(['passed', 'failed']),
  count: Schema.optionalKey(Schema.Int),
})

/** What a run reports: the phases that ran, whether all of them held, and the marker id it read. */
const ProofReport = Schema.Struct({
  checks: Schema.Array(ProofPhase),
  ok: Schema.Boolean,
  thread: Schema.NullOr(Schema.String),
})

/** One finished smoke: its exit code and the two streams it printed (bodies, statuses, counts — never a token). */
interface SmokeRun {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/** A failing run's output without Node's stack frames: the sentences that say what did not hold. */
const withoutFrames = (text: string) =>
  text
    .split('\n')
    .filter(line => !/^\s+at /u.test(line))
    .join('\n')

/** The first non-empty line of a run's output: the one sentence a report quotes. */
const firstLine = (text: string) =>
  withoutFrames(text)
    .split('\n')
    .map(line => line.trim())
    .find(line => line !== '') ?? ''

/**
 * The two decisions the check makes without a network: the command it may run, and what the smoke printed. A check the
 * owner re-runs by hand must judge the same lines the same way, so both live here, pure, and the test feeds them the
 * output a deployment prints. `never redeploys` is structural: nothing in this module builds a wrangler command.
 */
export class CloudflareLive {
  static readonly gate = gate
  static readonly inputs = inputs
  static readonly proven = proven

  /** The one command the check ever runs: the smoke, no `--seed`, the bearer left to the caller's environment. */
  static readonly command = (options: { readonly origin: string; readonly thread: string }) => ({
    command: 'node',
    args: [smokeScript, '--origin', options.origin, '--thread', options.thread, '--json'],
  })

  /** What one smoke run proves: a green report whose every read-only phase held, phase by phase. */
  static readonly verdict = (run: SmokeRun): CheckResult => {
    if (run.exitCode !== 0) {
      const said = firstLine(`${run.stderr}\n${run.stdout}`)
      return Checks.failed(
        new CheckFailure({
          message: `the smoke against the deployment stopped: ${said === '' ? `exit ${run.exitCode} with no output` : said}`,
          hint: `read it as it printed: NOTRECODE_TOKEN=<the deployment bearer> node ${smokeScript} --origin <url> --thread <id>. The check reads the deployment and never redeploys it; a missing marker is restored by the owner's \`--seed\` run`,
          evidence: Checks.tail(withoutFrames(run.stdout), withoutFrames(run.stderr), 8),
        }),
      )
    }
    const printed = run.stdout.trim().split('\n').at(-1) ?? ''
    const report = Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(ProofReport))(printed))
    if (report === undefined)
      return Checks.failed(
        new CheckFailure({
          message: 'the smoke exited 0 but printed no report this check can read',
          hint: `run it by hand to see what it printed: NOTRECODE_TOKEN=<the deployment bearer> node ${smokeScript} --origin <url> --thread <id> --json`,
          evidence: Checks.quote(run.stdout, 6),
        }),
      )
    const evidence = report.checks.map(check => `${check.status} ${check.phase}${check.count === undefined ? '' : ` count=${check.count}`}`).join('\n')
    const failed = report.checks.filter(check => check.status === 'failed').map(check => check.phase)
    if (!report.ok || failed.length > 0)
      return Checks.failed(
        new CheckFailure({
          message: `the deployment did not hold every phase; ${failed.length > 0 ? `failed: ${failed.join(', ')}` : 'the run reported itself not ok'}`,
          hint: 'the phase names the claim: `isolation` failing means both installations reached one Durable Object (check that the Worker routes x-maocode-installation), `marker` the seeded thread is gone, `auth` the secret binding accepts more than the deployment bearer',
          evidence,
        }),
      )
    const missing = proven.filter(phase => !report.checks.some(check => check.phase === phase && check.status === 'passed'))
    if (missing.length > 0)
      return Checks.failed(
        new CheckFailure({
          message: `the run never proved ${missing.join(', ')}`,
          hint: `the read-only smoke reports ${proven.join(', ')}; a run that stops early prints the phase it stopped at`,
          evidence,
        }),
      )
    return Checks.passed(
      `the deployment answered /health, refused a write without the bearer, read the seeded marker out of proof-primary's Durable Object SQLite, and kept proof-isolation apart`,
      evidence,
    )
  }
}

export const cloudflareLive: Check = {
  id: 'deploy/cloudflare-live',
  title: 'The deployed Worker answers authenticated writes from its Durable Object SQLite and keeps installations apart',
  cost: 'machine',
  ledger: 'D1',
  requires: {
    env: [gate, ...inputs],
    binaries: ['node'],
    note: `needs an owner-approved deployment (${gate}=1, NOTRECODE_CF_PROOF_URL and NOTRECODE_CF_PROOF_THREAD from the \`--seed\` run, NOTRECODE_CF_PROOF_TOKEN the deployment bearer); it reads the deployment and never redeploys it`,
  },
  run: context =>
    Effect.gen(function* () {
      if (context.env[gate] !== '1')
        return Checks.skipped(
          `${gate}=1 is not set: the check reads a deployed Worker only when the owner opts in, because a deployment is the owner's resource and this check never redeploys one`,
        )
      const missing = inputs.filter(name => (context.env[name] ?? '') === '')
      if (missing.length > 0)
        return Checks.skipped(
          `${missing.join(', ')} is not set: the owner's \`--seed\` run prints the marker id (NOTRECODE_CF_PROOF_THREAD) for the origin it deployed, and NOTRECODE_CF_PROOF_TOKEN is that deployment's bearer`,
        )
      const run = yield* Commands.run({
        ...CloudflareLive.command({ origin: context.env[inputs[0]] ?? '', thread: context.env[inputs[1]] ?? '' }),
        cwd: context.repoRoot,
        // The bearer reaches the smoke's environment and nothing else: argv is world-readable.
        env: { NOTRECODE_TOKEN: context.env[inputs[2]] ?? '' },
        timeoutMs: 120_000,
      })
      return CloudflareLive.verdict(run)
    }),
}
