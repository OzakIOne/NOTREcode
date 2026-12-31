import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Alchemy from 'alchemy'
import { Config, Effect, Redacted } from 'effect'
import { DomainGuard } from './src/domain-guard.ts'
import { Settings } from './src/settings.ts'
import { StateStore } from './src/state-store.ts'

/**
 * The shared work list on Cloudflare: one Worker and the `WorkServiceObject` Durable Object (SQLite), one object per
 * workspace, served on one hostname of the deployer's own zone. No `workers.dev` address and no preview address beside
 * it: the one name is the only way in.
 *
 * The hostname, the workspace's name and the setup code come from the environment at deploy time, so no deployer's
 * host name lands in the repository — anybody else hosts this service too. The setup code is bound as `secret_text`
 * and never in the repository; the state store keeps it in the deploy's record, encrypted, and it works for one join
 * only. `wrangler.jsonc` stays the local workerd config (`wrangler dev`, the system
 * test), and the deploy steps are README.md › Deploy.
 *
 * A custom domain creates the one DNS record of that exact name and nothing else: a wildcard of the zone and every
 * other name stay as they are. Attaching a custom domain to a name that already holds a record of its own fails, it
 * never replaces one — and the shared domain guard (`src/domain-guard.ts`) refuses before that, naming what sits there. The one record it accepts is
 * the one this Worker's own attachment made, so a second deploy goes through.
 */

const workerName = 'notrecode-work-service'

const workService = Effect.gen(function* () {
  const hostname = yield* Config.String('WORK_SERVICE_DOMAIN')
  const liveClaims = yield* Config.String('LIVE_CLAIMS').pipe(Config.withDefault(String(Settings.defaultLiveClaims)))
  const problem = Settings.problemOf({ setupCode: Redacted.value(yield* Config.Redacted('SETUP_CODE')), liveClaims })
  if (problem !== undefined) return yield* DomainGuard.refuse(problem)
  const { zone, recordCheck } = yield* DomainGuard.guard(hostname, worker => worker === workerName)

  const worker = yield* Cloudflare.Worker('WorkService', {
    name: workerName,
    main: './src/worker.ts',
    compatibility: { date: '2026-11-01' },
    observability: { enabled: true },
    // The one name is the way in: no workers.dev address and no `<name>.<domain>` preview address beside it.
    workersDev: { enabled: false, previewsEnabled: false },
    domain: { name: hostname, zoneId: zone.id },
    // One limit for the Worker and for the Durable Object in its script, per request: Cloudflare gives an object "the same
    // per invocation CPU limits as any Workers do" (developers.cloudflare.com/durable-objects/platform/limits). The
    // largest publish, 2,000 items, took 63 ms in the system test's workerd; 1,000 ms leaves room for a slower machine
    // and still ends a request that runs away long before Cloudflare's default of 30 seconds.
    limits: { cpuMs: 1_000 },
    env: {
      WORK: Cloudflare.DurableObject('WorkServiceObject'),
      // Counted per caller's address, before the object is reached: a stranger's flood costs a request and a 429.
      THROTTLE: Cloudflare.RateLimit('WorkServiceThrottle', { namespaceId: 2711, simple: { limit: 60, period: 60 } }),
      WORKSPACE: Config.String('WORKSPACE'),
      SETUP_CODE: Config.Redacted('SETUP_CODE'),
      LIVE_CLAIMS: liveClaims,
    },
  })

  return { worker, recordCheck }
})

export default Alchemy.Stack(
  'notrecode-work-service',
  { providers: Cloudflare.providers(), state: Cloudflare.state({ workerName: StateStore.workerName }) },
  Effect.gen(function* () {
    const { worker, recordCheck } = yield* workService

    return { url: worker.url, domain: worker.domain, recordCheck }
  }),
)
