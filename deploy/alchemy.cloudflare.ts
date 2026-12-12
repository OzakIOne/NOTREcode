import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Alchemy from 'alchemy'
import { Config, Effect } from 'effect'
import { keepSideEffects } from './src/bundle.ts'

/**
 * Cloudflare profile: one async Worker routes every installation to its own `ThreadsObject` Durable Object, which hosts
 * the maocode kernel with the threads plugin on the object's SQLite database and serves the transport over Fetch.
 *
 * `main` is a plain module (no Alchemy imports at runtime), so the same file is bundled by `src/build-worker.ts` for the
 * local workerd test. `build.input.treeshake` mirrors that build: without it the transport barrel keeps `node:http`.
 *
 * Nothing here runs against a real account without credentials. See README.md for the exact commands.
 */
const ThreadsWorker = Cloudflare.Worker('MaocodeThreads', {
  main: './src/worker.ts',
  compatibility: { date: '2026-11-01' },
  build: { input: { treeshake: { moduleSideEffects: keepSideEffects } } },
  env: {
    THREADS: Cloudflare.DurableObject('ThreadsObject'),
    // One relay room per rendezvous id: phones reach installations behind NAT through it, end-to-end encrypted.
    RELAY: Cloudflare.DurableObject('RelayRoom'),
    // Resolved at deploy time from the environment and bound as a `secret_text`: never in state, never in the repo.
    NOTRECODE_TOKEN: Config.Redacted('NOTRECODE_TOKEN'),
    NOTRECODE_PARTICIPANT: Config.String('NOTRECODE_PARTICIPANT').pipe(Config.withDefault('cloudflare-worker')),
  },
})

export default Alchemy.Stack(
  'maocode-cloudflare',
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* ThreadsWorker
    return { url: worker.url }
  }),
)
