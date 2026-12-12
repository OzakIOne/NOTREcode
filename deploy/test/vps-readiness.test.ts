import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path, Ref, Scope, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess } from 'effect/process'

/**
 * `deploy/scripts/vps-deploy.sh --check-readiness <url>`, driven the way the deploy runs it over SSH: a real `bash`
 * process against a real loopback responder. What is proven is the step that decides whether a restart worked, so the
 * cases are the ones a person would try by hand — a unit that comes up, one that never does, and one that answers
 * something that is not `200`.
 *
 * Nothing here reaches a host: no `rsync`, no `systemctl`, no `NOTRECODE_VPS_HOST`. The responder stands in for the
 * service's own `/health`, the only thing the probe reads, and the `sleep` on `PATH` is the case's own no-wait clock.
 */

/** The checkout the test runs in: `deploy/scripts/vps-deploy.sh` beside the test's own package. */
const repoRoot = `${import.meta.dirname}/../..`

const script = `${repoRoot}/deploy/scripts/vps-deploy.sh`

/** The probe bound `readiness_attempts` in the script sets. Named here on purpose: changing it changes a claim. */
const attempts = 20

interface Responder {
  /** `http://127.0.0.1:<port>/health`, where the probe asks. */
  readonly health: string
  /** How many probes arrived: the count the bounded window is stated in. */
  readonly seen: Ref.Ref<number>
}

/**
 * A loopback server that answers `/health` with `statuses` in order, then with the last one forever: `[503, 200]` is a
 * unit that recovers on the second probe, `[503]` one that never does. Every other path is `404`, as on the real server.
 */
const responder = (statuses: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const queue = yield* Ref.make(statuses)
    const seen = yield* Ref.make(0)
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const base = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          if ((request.url.split('?')[0] ?? '') !== '/health') return HttpServerResponse.text('not found', { status: 404 })
          yield* Ref.update(seen, count => count + 1)
          const status = yield* Ref.modify(queue, remaining => [remaining[0] ?? 503, remaining.length > 1 ? remaining.slice(1) : remaining])
          return status === 200
            ? HttpServerResponse.text('{"status":"ok"}', { status, contentType: 'application/json' })
            : HttpServerResponse.text(`unhealthy ${status}`, { status })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
    return { health: `${base}/health`, seen } satisfies Responder
  })

/**
 * A directory holding a `sleep` that returns at once. The probe's one-second wait is a clock, not the claim: the case
 * proves how many probes the window allows, and the shim keeps the run free of real waits. It is this fixture's, not a
 * production environment variable, so the shipped script runs exactly its own code.
 */
const instantClock = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-clock-' })
  const shim = path.join(dir, 'sleep')
  yield* fs.writeFileString(shim, '#!/bin/sh\nexit 0\n')
  yield* fs.chmod(shim, 0o755)
  return dir
})

interface Ran {
  readonly exitCode: number
  readonly output: string
}

/** One `bash vps-deploy.sh --check-readiness <url>`, with the case's clock first on `PATH` so `curl` still resolves. */
const runProbe = (options: { readonly url: string; readonly clock: string }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const child = yield* ChildProcess.make('bash', [script, '--check-readiness', options.url], {
        env: { PATH: `${options.clock}:${process.env['PATH'] ?? ''}` },
        extendEnv: true,
        stdin: 'ignore',
      })
      const [exitCode, stdout, stderr] = yield* Effect.all(
        [child.exitCode, Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))],
        { concurrency: 'unbounded' },
      )
      return { exitCode: Number(exitCode), output: `${stdout}${stderr}` } satisfies Ran
    }),
  )

describe('the post-restart readiness probe', () => {
  // NodeServices is what the test provides; each case opens a scope for its own responder and clock.
  type TestServices = Layer.Success<typeof NodeServices.layer> | Scope.Scope

  // One real `bash`, one loopback server and a handful of curl round trips per case: seconds, not milliseconds.
  const live = (name: string, test: () => Effect.Effect<void, unknown, TestServices>) =>
    it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 20_000)

  live('exits zero once /health answers 200 after a 503', () =>
    Effect.gen(function* () {
      const service = yield* responder([503, 200])
      const ran = yield* runProbe({ url: service.health, clock: yield* instantClock })
      assert.strictEqual(ran.exitCode, 0, `a unit that recovers is a successful deploy:\n${ran.output}`)
      assert.strictEqual(yield* Ref.get(service.seen), 2, 'the probe stops on the first 200, it does not use up the window')
      assert.match(ran.output, /maocode-threads/u, 'the deploy says which unit answered')
    }),
  )

  live('refuses to report success when /health keeps answering 503', () =>
    Effect.gen(function* () {
      const service = yield* responder([503])
      const ran = yield* runProbe({ url: service.health, clock: yield* instantClock })
      assert.notStrictEqual(ran.exitCode, 0, `an unhealthy unit must fail the deploy:\n${ran.output}`)
      assert.match(ran.output, /maocode-threads/u, 'the failure names the unit the journal hint is about')
      assert.strictEqual(yield* Ref.get(service.seen), attempts, 'the retry window is bounded, not endless')
    }),
  )

  live('refuses to report success when /health is missing', () =>
    Effect.gen(function* () {
      const service = yield* responder([404])
      const ran = yield* runProbe({ url: service.health, clock: yield* instantClock })
      assert.notStrictEqual(ran.exitCode, 0, `a 404 is not a healthy service:\n${ran.output}`)
      assert.match(ran.output, /maocode-threads/u, 'the failure names the unit the journal hint is about')
      assert.strictEqual(yield* Ref.get(service.seen), attempts, 'the retry window is bounded, not endless')
    }),
  )
})
