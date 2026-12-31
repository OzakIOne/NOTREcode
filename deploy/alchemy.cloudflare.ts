import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Alchemy from 'alchemy'
import { Config, Effect, Redacted } from 'effect'
import { keepSideEffects } from './src/bundle.ts'
import { DomainGuard } from '@notrecode/work-service/domain-guard'
import { StateStore } from '@notrecode/work-service/state-store'

/**
 * Cloudflare profile: one async Worker routes every installation to its own `ThreadsObject` Durable Object, which hosts
 * the NOTREcode kernel with the threads plugin on the object's SQLite database and serves the transport over Fetch.
 *
 * `main` is a plain module (no Alchemy imports at runtime), so the same file is bundled by `src/build-worker.ts` for the
 * local workerd test. `build.input.treeshake` mirrors that build: without it the transport barrel keeps `node:http`.
 *
 * Deploy records live in NOTREcode's own store, `notrecode-state` (made once with `node --run state -- bootstrap
 * notrecode-state` in `apps/work-service`), never in the account's default one. Nothing here runs against a real account
 * without credentials. See README.md for the exact commands.
 *
 * `NOTRECODE_DOMAIN` (optional) serves the Worker on one host name of the deployer's own zone as well, read from the
 * environment so no host name lands in the repository. The shared domain guard refuses before anything is written when
 * the name is outside the account's zones, holds a record of its own or is attached to a Worker of another stack.
 * Deploying again without it detaches the name and removes the one record the attachment made.
 *
 * `NOTRECODE_BUILD` (optional) is the commit id the deploy is built from, answered on `GET /health` as `build` so a person
 * can tell which build is live. Anything but a hexadecimal commit id is refused before anything is created.
 */
const shortestToken = 32

/** A commit id, short or full: the only thing `GET /health` may say about a deployment. */
const commitId = /^[0-9a-f]{7,64}$/

/** The Worker's physical name starts with the stack's name: a host name attached to one of those is this stack's own. */
const ourWorker = (worker: string) => worker.startsWith('notrecode-cloudflare-')

const threadsWorker = (domain: { readonly name: string; readonly zoneId: string } | undefined, build: string) =>
  Cloudflare.Worker('NotrecodeThreads', {
    ...(domain === undefined ? {} : { domain }),
    main: './src/worker.ts',
    compatibility: { date: '2026-11-01' },
    build: { input: { treeshake: { moduleSideEffects: keepSideEffects } } },
    env: {
      THREADS: Cloudflare.DurableObject('ThreadsObject'),
      // One relay room per rendezvous id: phones reach installations behind NAT through it, end-to-end encrypted.
      RELAY: Cloudflare.DurableObject('RelayRoom'),
      // Counted per caller's address before a relay room is reached. Ids are per account, so this one differs from the work
      // service's (2711).
      ROOM_THROTTLE: Cloudflare.RateLimit('NotrecodeRoomThrottle', { namespaceId: 2712, simple: { limit: 20, period: 60 } }),
      // Counted per caller's address before an installation's object is reached, on every other route.
      REQUEST_THROTTLE: Cloudflare.RateLimit('NotrecodeRequestThrottle', { namespaceId: 2713, simple: { limit: 600, period: 60 } }),
      // Resolved at deploy time from the environment and bound as a `secret_text`, never in the repository. The deploy's
      // record keeps it encrypted in `notrecode-state`, so whoever reads that store with its key reads the token too.
      NOTRECODE_TOKEN: Config.Redacted('NOTRECODE_TOKEN'),
      NOTRECODE_PARTICIPANT: Config.String('NOTRECODE_PARTICIPANT').pipe(Config.withDefault('cloudflare-worker')),
      // Comma-separated installations this Worker serves; empty means the one named `default`. Any other is answered 404.
      NOTRECODE_INSTALLATIONS: Config.String('NOTRECODE_INSTALLATIONS').pipe(Config.withDefault('')),
      // Pairing by code through this Worker's own relay room: off unless `on`, and then offers name NOTRECODE_RELAY_URL
      // (`wss://<this worker's host>`), read from the environment so no address lives in the repository.
      NOTRECODE_PAIRING: Config.String('NOTRECODE_PAIRING').pipe(Config.withDefault('off')),
      NOTRECODE_RELAY_URL: Config.String('NOTRECODE_RELAY_URL').pipe(Config.withDefault('')),
      ...(build === '' ? {} : { NOTRECODE_BUILD: build }),
    },
  })

export default Alchemy.Stack(
  'notrecode-cloudflare',
  { providers: Cloudflare.providers(), state: Cloudflare.state({ workerName: StateStore.workerName }) },
  Effect.gen(function* () {
    // The token is the only way in for the owner: refuse a short one before anything is created.
    if (Redacted.value(yield* Config.Redacted('NOTRECODE_TOKEN')).length < shortestToken)
      return yield* Effect.die(
        new Error(`NOTRECODE_TOKEN has fewer than ${String(shortestToken)} characters. Make one with \`openssl rand -hex 32\`, then deploy again.`),
      )
    const build = (yield* Config.String('NOTRECODE_BUILD').pipe(Config.withDefault(''))).trim()
    if (build !== '' && !commitId.test(build))
      return yield* Effect.die(
        new Error('NOTRECODE_BUILD is not a commit id. Set it with `NOTRECODE_BUILD="$(git rev-parse HEAD)"`, or leave it unset, then deploy again.'),
      )
    const hostname = yield* Config.String('NOTRECODE_DOMAIN').pipe(Config.withDefault(''))
    const guarded = hostname === '' ? undefined : yield* DomainGuard.guard(hostname, ourWorker)
    const worker = yield* threadsWorker(guarded === undefined ? undefined : { name: hostname, zoneId: guarded.zone.id }, build)

    return { url: worker.url, ...(guarded === undefined ? {} : { domain: worker.domain, recordCheck: guarded.recordCheck }) }
  }),
)
