import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin } from '@maocode/kernel'
import { type Device, devicesList, type RelayStatus, relayStatus } from '@maocode/relay/contracts'
import devicesScreen from '@maocode/relay/tui/devices'
import { localConnection } from '@maocode/sdk'
import { Effect, Fiber, FileSystem, Path, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Devices screen's row for a device waiting for its owner to confirm it: the match code is what the person at the
 * terminal compares against the phone, so it leads the row. With an id of sixty characters and two exposure entries the
 * row is wider than the 100 columns a terminal usually gives it, and a code printed last is the field that falls off;
 * a device whose handshake carries no code says so instead of printing a placeholder that reads like a real one. The
 * row's own data still names the whole id, which is what `x` revokes. The last test opens the real screen over a real
 * kernel and records the frame, which is what proves the two fields on a terminal rather than in a string.
 */

const at = 1_700_000_000_000

/** The device waiting for its owner, with an id long enough to fill a 100-column row on its own. */
const pending = (change: Pick<Device, 'id'> & Partial<Device>): Device => ({
  did: `did:key:z6Mk${change.id}`,
  name: 'Pixel 9',
  expose: ['@default', '@project:acme/very-long-scope-name'],
  expiresAt: null,
  approve: false,
  owner: false,
  ownerGrantedAt: null,
  ownerGrantedBy: null,
  confirmedAt: null,
  sas: 'ABCD-EFGH',
  createdAt: at,
  lastSeenAt: null,
  revokedAt: null,
  ...change,
})

const long = pending({ id: `dev_${'p'.repeat(60)}` })

const row = (device: Device) => {
  const [first] = devicesScreen.rows({ devices: [device] })
  if (first === undefined) throw new Error('the row went missing')
  return first
}

describe('the devices screen', () => {
  it('a pending row leads with its match code', () => {
    const detail = row(long).detail
    assert.isTrue(detail.startsWith('match code ABCD-EFGH · '), `the match code comes first, whatever the id costs: ${detail}`)
  })

  it('a pending row with no code says it is unavailable', () => {
    const detail = row(pending({ id: `dev_${'p'.repeat(60)}`, sas: null })).detail
    assert.isTrue(detail.startsWith('match code unavailable · '), `no placeholder stands in for a code: ${detail}`)
    assert.notInclude(detail, 'XXXX-XXXX')
  })

  it('the row data still holds the full id', () => {
    assert.deepStrictEqual(row(long).data, { id: long.id })
  })
})

/** The two devices the frame shows: one with the code its handshake carried, one whose handshake carried none. */
const onScreen: ReadonlyArray<Device> = [
  pending({ id: `dev_${'p'.repeat(60)}`, name: 'Pixel 9', sas: 'ABCD-EFGH' }),
  pending({ id: `dev_${'q'.repeat(60)}`, name: 'Samsung A54', sas: null }),
]

const status: RelayStatus = {
  relay: 'wss://relay.example.com',
  rendezvous: 'rdv_0123456789',
  installation: 'did:key:z6Mkinstallation',
  peerUrl: null,
  connection: 'connected',
  path: { kind: 'relay', via: 'wss://relay.example.com' },
  direct: [],
  devicePaths: [],
  sessions: 1,
  devices: 2,
  callerOwner: true,
  pendingPairings: 1,
}

/** The real contracts, answered by the two rows above: the frame is drawn from what `devices.list` and `relay.status` say. */
const fixture = definePlugin({
  id: 'relay-fixture',
  version: '0.1.0',
  operations: [devicesList, relayStatus],
  setup: Effect.succeed([
    contribute(devicesList).impl({ name: 'relay-fixture', run: () => Effect.succeed({ devices: onScreen }) }),
    contribute(relayStatus).impl({ name: 'relay-fixture', run: () => Effect.succeed(status) }),
  ]),
})

const artifacts = globalThis.process?.env['NOTRECODE_SCREENSHOTS'] === '1'

/** The order's evidence: the `/devices` frame at 100x24, written on `NOTRECODE_SCREENSHOTS=1` and compared otherwise. */
const record = (seen: Seen) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(import.meta.dirname, '..', 'artifacts', 'h3-device-match-code.txt')
    const text = `$ mao tui, scratch home, scripted model; /devices at 100x24, two pending devices with 60-character ids\n${seen.text}\n`
    if (artifacts) return yield* fs.writeFileString(file, text)
    assert.strictEqual(yield* fs.readFileString(file), text, 'apps/tui/artifacts/h3-device-match-code.txt drifted; refresh it with NOTRECODE_SCREENSHOTS=1')
  })

/** A real clock: the TUI loop and its frame waits run on it, so `it.live` is what the frame needs. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

live(
  'the frame at 100 columns leads both pending rows with their code',
  () =>
    Effect.gen(function* () {
      const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
      const connection = localConnection({
        home,
        project: null,
        capabilities: ['models', 'agent-loop'],
        scripted: [{ text: ['Ready.'] }],
        plugins: [fixture],
      })
      yield* Effect.addFinalizer(() => connection.close)

      const term = yield* makeTestTerminal({ columns: 100, rows: 24 })
      const frames = yield* makeFrames
      const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
        Effect.provideService(Terminal.Terminal, term.terminal),
        Effect.forkScoped,
      )
      yield* frameMatching(frames, seen => seen.model.connection === 'ready', 'the ready connection')

      yield* term.type('/devices')
      yield* term.press('return')
      const opened = yield* frameMatching(
        frames,
        // The box and its title ("Devices · 0") are drawn before `devices.list` answers: the rows are there once it stops loading.
        seen => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'devices' && !seen.model.overlay.loading && seen.text.includes('Devices ·'),
        'the devices screen with its rows',
      )
      // The code the row would otherwise lose to the id: the field a person reads first is the field printed first.
      assert.include(opened.text, 'match code ABCD-EFGH · dev_ppppppp', 'the code leads the row the long id would fill')
      assert.include(opened.text, 'match code unavailable · dev_qqqqqqq', 'a device with no code says so, and says it first')
      assert.notInclude(opened.text, 'XXXX-XXXX')
      yield* record(opened)

      yield* term.press('escape', 'ctrl+q')
      yield* Fiber.join(tui)
    }),
  // Boots a runtime with SQLite and runs the TUI's real loop: about 4 s here, more when the machine is loaded.
  30_000,
)
