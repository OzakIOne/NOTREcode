import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { CheckContext } from '../src/check.ts'
import { CloudflareLive, cloudflareLive } from '../src/checks/deploy.ts'
import { checks } from '../src/checks/index.ts'

/**
 * plans/17 D1 and VISION 12.3: the Cloudflare profile was plan-only (`deploy/cloudflare-plan`), and `deploy/README.md`
 * Open 1 said no real deploy ever ran. `deploy/cloudflare-live` is the check that reads the deployed Worker back:
 * unauthenticated `/health`, an authenticated write into the Durable Object's SQLite, the seeded marker read by id under
 * `proof-primary`, and `proof-isolation` unable to read it. Nothing would run it unless the registry names it, and it
 * must never reach the origin on a machine where the owner has not opted in.
 *
 * The verdict is judged here from what `deploy/src/worker-proof.ts --json` prints — fixture in, verdict out — so a
 * deployment that is half-working is named without an account, a bearer or a network.
 */

/** Exactly what a read-only run prints for a deployment that answers every phase (`--json`, one line). */
const greenReport = JSON.stringify({
  checks: [
    { phase: 'health', status: 'passed' },
    { phase: 'auth', status: 'passed' },
    { phase: 'probe', status: 'passed' },
    { phase: 'marker', status: 'passed', count: 1 },
    { phase: 'isolation', status: 'passed', count: 0 },
  ],
  ok: true,
  thread: 'thread-marker',
})

/** The same run where `proof-isolation` read the marker: the two installations share one Durable Object. */
const sharedDatabaseReport = JSON.stringify({
  checks: [
    { phase: 'health', status: 'passed' },
    { phase: 'auth', status: 'passed' },
    { phase: 'probe', status: 'passed' },
    { phase: 'marker', status: 'passed', count: 1 },
    { phase: 'isolation', status: 'failed' },
  ],
  ok: false,
  thread: 'thread-marker',
})

/** An owner whose `--seed` ran on another deployment never handed its marker id over: the run stops at setup. */
const unseededStderr =
  'WorkerProofFailed: no marker id was given. run once with --seed: the owner run finds or creates the single cloudflare-proof marker and prints its id.\n'

/** A context whose environment is the map below: the check reads nothing else. */
const contextWith = (env: Readonly<Record<string, string>>): CheckContext => ({ repoRoot: '/repo', env, platform: 'linux' })

describe('the deployed Cloudflare Durable Object check', () => {
  it('is registered as deploy/cloudflare-live, beside the plan-only check it completes', () => {
    const ids = checks.map(check => check.id)
    expect(ids).toContain('deploy/cloudflare-live')
    expect(ids).toContain('deploy/cloudflare-plan')
  })

  it('closes D1, names its three inputs and the owner gate, and never carries a value', () => {
    expect(cloudflareLive.ledger).toBe('D1')
    expect(cloudflareLive.requires.env).toEqual([
      'NOTRECODE_VERIFY_CLOUDFLARE',
      'NOTRECODE_CF_PROOF_URL',
      'NOTRECODE_CF_PROOF_THREAD',
      'NOTRECODE_CF_PROOF_TOKEN',
    ])
    // A check that needs a process, not a token on this machine: the bearer comes from the owner's environment.
    expect(cloudflareLive.requires.binaries).toEqual(['node'])
    expect(cloudflareLive.requires.note).toContain('NOTRECODE_VERIFY_CLOUDFLARE')
    expect(cloudflareLive.requires.note).toContain('never redeploys')
  })

  it('runs the read-only smoke, with the bearer in the environment and never in argv', () => {
    const command = CloudflareLive.command({ origin: 'https://maocode-threads-proof.example.workers.dev', thread: 'thread-marker' })
    expect(command.command).toBe('node')
    expect(command.args).toEqual([
      'deploy/src/worker-proof.ts',
      '--origin',
      'https://maocode-threads-proof.example.workers.dev',
      '--thread',
      'thread-marker',
      '--json',
    ])
    // The one command this check builds is the smoke: no `wrangler`, no `alchemy`, no `--seed`, nothing that could
    // create, update or remove the deployment or write the marker.
    expect(command.args.filter(argument => /wrangler|alchemy|--seed/u.test(argument))).toEqual([])
  })

  it('passes over a report where every read-only phase held, and keeps the phases and their counts', () => {
    const verdict = CloudflareLive.verdict({ exitCode: 0, stdout: `${greenReport}\n`, stderr: '' })
    expect(verdict.status).toBe('passed')
    expect(verdict.detail).toContain('proof-primary')
    expect(verdict.detail).toContain('proof-isolation')
    expect(verdict.evidence).toContain('passed marker count=1')
    expect(verdict.evidence).toContain('passed isolation count=0')
  })

  it('fails naming the phase that did not hold, and the one thing to do about it', () => {
    const verdict = CloudflareLive.verdict({ exitCode: 0, stdout: `${sharedDatabaseReport}\n`, stderr: '' })
    expect(verdict.status).toBe('failed')
    expect(verdict.detail).toContain('isolation')
    expect(verdict.detail).toContain('x-maocode-installation')
  })

  it('fails when the run stopped, quoting the smoke and staying read-only', () => {
    const verdict = CloudflareLive.verdict({ exitCode: 1, stdout: '', stderr: unseededStderr })
    expect(verdict.status).toBe('failed')
    expect(verdict.detail).toContain('no marker id was given')
    expect(verdict.detail).toContain('--seed')
    expect(verdict.evidence).toContain('no marker id was given')
  })

  it.effect(
    'skips before any request when the owner has not set the gate',
    () =>
      Effect.gen(function* () {
        // The origin is a closed loopback port: a check that reached the network would fail here, not skip.
        const result = yield* Effect.scoped(
          cloudflareLive.run(
            contextWith({
              NOTRECODE_CF_PROOF_URL: 'http://127.0.0.1:1',
              NOTRECODE_CF_PROOF_THREAD: 'thread-marker',
              NOTRECODE_CF_PROOF_TOKEN: 'not-a-real-bearer',
            }),
          ),
        )
        expect(result.status).toBe('skipped')
        expect(result.detail).toContain('NOTRECODE_VERIFY_CLOUDFLARE=1')
      }).pipe(Effect.provide(NodeServices.layer)),
    10_000,
  )

  it.effect(
    'skips naming the input that is missing, still before any request',
    () =>
      Effect.gen(function* () {
        const result = yield* Effect.scoped(
          cloudflareLive.run(
            contextWith({ NOTRECODE_VERIFY_CLOUDFLARE: '1', NOTRECODE_CF_PROOF_URL: 'http://127.0.0.1:1', NOTRECODE_CF_PROOF_TOKEN: 'not-a-real-bearer' }),
          ),
        )
        expect(result.status).toBe('skipped')
        expect(result.detail).toContain('NOTRECODE_CF_PROOF_THREAD')
        expect(result.detail).toContain('--seed')
      }).pipe(Effect.provide(NodeServices.layer)),
    10_000,
  )
})
