import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { computeGet, computeList, computeProviders, type Machine, operations, type ProviderInfo } from '@maocode/compute/contracts'
import { contribute, definePlugin } from '@maocode/kernel'
import { localConnection } from '@maocode/sdk'
import { ScreenSpecs } from '@maocode/cli-plugin/tui'
import { Effect, Fiber, FileSystem, Path, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { Paint } from '../src/render/paint.ts'
import { view } from '../src/app/view.ts'
import { darkTheme } from '../src/app/theme.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Compute screen's `d` on a machine whose adapter reported how it is really isolated (`plans/work/ui-parity.md` rank 8).
 * `compute.get` carries `isolation` (`kind`, `via`, and the warning an adapter writes when it settled for a weaker
 * isolation than asked) and `forkedFrom` (`compute.fork`); the CLI prints them, so the TUI's detail must draw them too
 * and leave them out when the machine has neither. Frames come from the real TUI loop over a local connection, so every
 * press is one kernel call the real contracts validated.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

const machine = (change: Pick<Machine, 'id' | 'provider' | 'state'> & Partial<Machine>): Machine => ({
  spec: {},
  workerId: change.id,
  runId: `compute-provision-${change.id}`,
  reason: null,
  createdAt: 1_700_000_000_000,
  readyAt: 1_700_000_060_000,
  releasedAt: null,
  lastUsedAt: null,
  idleTtlMs: 900_000,
  costMicrosPerHour: 1_000_000,
  costMicros: 250_000,
  ...change,
})

/** The warning a microVM engine that is not installed leaves behind: why the adapter chose the weaker isolation. */
const weaker = 'no microVM engine is usable: falling back to docker+runsc'

/**
 * One copy forked from another machine, which its adapter isolated with gvisor instead of a microVM, and one plain local
 * machine with no isolation and no parent: the detail must show the first fully and say nothing extra about the second.
 */
const machines: ReadonlyArray<Machine> = [
  machine({
    id: 'fc-copy',
    provider: 'microvm',
    state: 'ready',
    forkedFrom: 'fc-base',
    isolation: { kind: 'gvisor', via: 'docker+runsc', warning: weaker },
  }),
  machine({ id: 'plain-box', provider: 'local', state: 'ready', spec: { cpu: 2 } }),
]

const providers: ReadonlyArray<ProviderInfo> = [
  {
    provider: 'microvm',
    description: 'A microVM on a host, with fork support.',
    configured: true,
    hint: null,
    costMicrosPerHour: 0,
    supports: ['cpu', 'memoryMb'],
    capabilities: ['fork'],
  },
  {
    provider: 'local',
    description: 'A directory on this machine that runs the worker as a process.',
    configured: true,
    hint: null,
    costMicrosPerHour: 0,
    supports: ['cpu', 'labels'],
  },
]

/** `compute.get` takes a machine id; the fixture reads it the way the screen sends it. */
const machineIdOf = (input: Schema.Json) => ScreenSpecs.decode(Schema.Struct({ machineId: Schema.String }), input).machineId

/** The real contracts, with an implementation that answers the samples above and records what the TUI really sent. */
const fixture = (calls: Ref.Ref<ReadonlyArray<Call>>) => {
  const record = (operation: string) => (input: Schema.Json) => Ref.update(calls, all => [...all, { operation, input }])
  const answer = <A extends Schema.Json>(operation: string, input: Schema.Json, output: A) => Effect.andThen(record(operation)(input), Effect.succeed(output))
  return definePlugin({
    id: 'compute-isolation-fixture',
    version: '0.1.0',
    operations,
    setup: Effect.succeed([
      contribute(computeList).impl({ name: 'compute-isolation-fixture', run: input => answer('compute.list', input, [...machines]) }),
      contribute(computeProviders).impl({ name: 'compute-isolation-fixture', run: input => answer('compute.providers', input, [...providers]) }),
      contribute(computeGet).impl({
        name: 'compute-isolation-fixture',
        run: input =>
          answer(
            'compute.get',
            input,
            machines.find(entry => entry.id === machineIdOf(input)) ?? machine({ id: 'missing', provider: 'local', state: 'failed' }),
          ),
      }),
    ]),
  })
}

/** Frames are evidence (golden rule 9), written only with `NOTRECODE_SCREENSHOTS=1`, so a run never rewrites them. */
const recording = process.env['NOTRECODE_SCREENSHOTS'] === '1'

const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (!recording) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'e2-compute-detail')
    yield* fs.makeDirectory(directory, { recursive: true })
    const size = `${seen.model.width}x${seen.model.height}`
    yield* fs.writeFileString(path.join(directory, `${name}-${size}.txt`), `${seen.text}\n`)
    const colored = Paint.frame({ previous: undefined, next: view(seen.model, darkTheme).screen, depth: 'truecolor', cursor: null })
    yield* fs.writeFileString(path.join(directory, `${name}-${size}.ansi`), `${colored}\n`)
  })

/** The rendered state stays what it was: these frames are the schema's, not a new drawing. */
const snapshot = (name: string, seen: Seen) =>
  Effect.andThen(
    record(name, seen),
    Effect.promise(() => expect(seen.text).toMatchFileSnapshot(`./__screens__/isolation-${name}-${seen.model.width}x${seen.model.height}.txt`)),
  )

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'compute' && seen.model.overlay.rows.length >= 3 && settled(seen)
const shows = (seen: Seen, text: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(text) && settled(seen)

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the compute detail', () => {
  live(
    'draws the parent, the isolation an adapter chose and its warning, and leaves them out when a machine has neither',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [fixture(calls)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready', 'the ready connection')

        yield* term.type('/compute')
        yield* term.press('return')
        yield* frameMatching(frames, inScreen, 'the machine rows')

        // `d` on the forked copy: what forked it, how it is really isolated, and why not the way it asked for.
        yield* term.type('d')
        const copy = yield* frameMatching(frames, seen => shows(seen, 'compute.get'), 'the forked machine detail')
        assert.include(copy.text, 'fc-copy · microvm · ready', 'the provider and state stay where they were')
        assert.include(copy.text, 'forked from fc-base', 'the machine it was forked from')
        assert.include(copy.text, 'isolation gvisor (docker+runsc)', 'the isolation the adapter chose, not the provider')
        assert.include(copy.text, `warning ${weaker}`, 'a weaker isolation than asked for says why')
        assert.deepStrictEqual((yield* Ref.get(calls)).at(-1), { operation: 'compute.get', input: { machineId: 'fc-copy' } })
        yield* snapshot('forked-copy', copy)

        // The plain machine has no isolation and no parent: the detail says nothing about either.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.type('j')
        const moved = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rowKey === 'plain-box',
          'the second machine selected',
        )
        assert.include(moved.text, '● plain-box · local')
        yield* term.type('d')
        const plain = yield* frameMatching(
          frames,
          seen => seen.model.overlay._tag === 'OpResult' && seen.text.includes('plain-box · local · ready') && settled(seen),
          'the plain machine detail',
        )
        assert.notInclude(plain.text, 'forked from', 'a machine with no parent says so by omission')
        assert.notInclude(plain.text, 'isolation', 'no adapter reported one, so none is drawn')
        assert.notInclude(plain.text, 'warning')
        assert.deepStrictEqual((yield* Ref.get(calls)).at(-1), { operation: 'compute.get', input: { machineId: 'plain-box' } })
        yield* snapshot('plain-machine', plain)

        // The same detail wide, the frame a desktop terminal draws: the warning and the isolation stay one rule each.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the detail')
        yield* term.resize(120, 40)
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120 && seen.model.height === 40, 'the wide screen')
        yield* term.type('k')
        yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.model.overlay._tag === 'Screen' && seen.model.overlay.rowKey === 'fc-copy',
          'the forked copy selected again',
        )
        yield* term.type('d')
        const wide = yield* frameMatching(frames, seen => shows(seen, 'forked from fc-base') && seen.model.width === 120, 'the wide forked machine detail')
        assert.include(wide.text, `warning ${weaker}`)
        yield* snapshot('forked-copy-wide', wide)

        // Esc closes the result and leaves the screen, then one more closes the screen: an overlay holds the keys, so
        // `ctrl+q` only quits once none is left.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the detail')
        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop twice over: about 2 s here, more when the machine is loaded.
    30_000,
  )
})
