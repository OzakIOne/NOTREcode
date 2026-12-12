import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { type Connection, localConnection } from '@maocode/sdk'
import { Effect, Fiber, FileSystem, Path, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { Paint } from '../src/render/paint.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Policies screen's `c` dry run with arguments (VISION 3.24, the TUI half): the form it opens seeds both the tool and
 * an empty arguments object, so the one thing most rules decide on — the call's input — is editable there instead of
 * only on the command line. Two checks of the same tool, one whose arguments the installation rule matches and one whose
 * arguments it does not, answer differently; the recording proves the checked operation itself was never called, and the
 * frames are what a person reads while dragging the caret through the seed.
 */

interface Call {
  readonly operation: string
  readonly input: Schema.Json
}

/** The real connection, with every call it carries kept: what the screen sent is what the test reads, not a mock. */
const recorded = (inner: Connection, calls: Ref.Ref<ReadonlyArray<Call>>): Connection => ({
  ...inner,
  invokeEncoded: (operation, input) =>
    Effect.andThen(
      Ref.update(calls, all => [...all, { operation, input }]),
      inner.invokeEncoded(operation, input),
    ),
})

/** The frame's shape without the run-specific parts: a thread id or a lease would make a snapshot churn. */
const clean = (text: string) =>
  text
    .replace(/●/gu, ' ')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/[0-9a-f]{6,}[0-9a-f-]*…/gu, '<id>…')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const artifacts = process.env['NOTRECODE_SCREENSHOTS'] === '1'

/** The frames under the order's own directory: `apps/tui/artifacts/g2-policies-arguments/`. */
const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (!artifacts) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'g2-policies-arguments')
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(path.join(directory, `${name}-${seen.model.width}x${seen.model.height}.txt`), `${clean(seen.text)}\n`)
    const colored = Paint.frame({ previous: undefined, next: view(seen.model, darkTheme).screen, depth: 'truecolor', cursor: null })
    yield* fs.writeFileString(path.join(directory, `${name}-${seen.model.width}x${seen.model.height}.ansi`), `${colored}\n`)
  })

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inScreen = (seen: Seen) =>
  seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'policies' && seen.model.overlay.rows.length >= 1 && settled(seen)
const inForm = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpForm' && seen.model.overlay.tool.operation === operation && settled(seen)
const shows = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** One installation rule whose pattern only the arguments decide: the tool alone never tells it anything. */
const installationRule = { name: 'no force push', tool: 'shell.*', match: 'push.*--force', reason: 'rewrites shared history' }

const config = {
  plugins: { builtin: { inbox: { enabled: false }, policies: { enabled: true, config: { rules: [installationRule] } } } },
}

type Term = Effect.Success<ReturnType<typeof makeTestTerminal>>

/**
 * Both seeded fields filled, by the keys a person uses: the caret starts on the seed's first character, nine rights put
 * it inside the tool's quotes, and two lefts from the end land between the arguments' empty braces, which the members
 * are typed into.
 */
const fill = (term: Term, tool: string, members: string) =>
  Effect.gen(function* () {
    yield* term.press('home', ...Array.from({ length: 9 }, () => 'right'))
    yield* term.type(tool)
    yield* term.press('end', 'left', 'left')
    yield* term.type(members)
  })

describe('the policies dry run with arguments', () => {
  live(
    'seeds an arguments object, answers for the arguments it is given, and never calls the checked operation',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<Call>>([])
        const home = yield* scratchHome(config)
        const inner = localConnection({ home, project: null })
        yield* Effect.addFinalizer(() => inner.close)
        const connection = recorded(inner, calls)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, settled, 'the ready runtime')
        yield* term.type('/policies')
        // The slash row needs the exposed operations, which arrive after the first frame.
        yield* frameMatching(frames, seen => seen.text.includes('/policies') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.tools !== null, 'the policies screen')

        // `c` opens the dry run's form: the operation id and the arguments, both editable, so a rule that reads the input
        // is the one a check can decide.
        yield* term.type('c')
        const seeded = yield* frameMatching(frames, seen => inForm(seen, 'policies.check'), 'the check form')
        assert.include(seeded.text, '{"tool":"","arguments":{}}', 'the seed carries the call’s input as well as its tool')
        assert.include(seeded.text, 'input ›', 'the one field the form edits is the JSON the dry run takes')
        yield* snapshot('policies-check-arguments-form', seeded)
        yield* record('check-seeded', seeded)

        // The same tool twice: only the arguments cross the rule's pattern, and the dry run answers for them.
        yield* fill(term, 'shell.run', '"command":"git push --force"')
        const filled = yield* frameMatching(frames, seen => inForm(seen, 'policies.check') && seen.text.includes('--force'), 'the filled form')
        yield* record('check-filled', filled)
        yield* term.press('return')
        const denied = yield* frameMatching(frames, seen => shows(seen, 'policies.check'), 'the denied check')
        assert.include(denied.text, 'denied by no force push', 'the arguments the form carried are the ones the rule reads')
        yield* snapshot('policies-check-arguments-denied', denied)
        yield* record('check-denied', denied)

        // A form's answer belongs to no screen, so Esc closes to the composer and `/policies` lists the rules again.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* term.type('/policies')
        yield* frameMatching(frames, seen => seen.text.includes('/policies') && seen.model.focus === 'composer', 'the slash row again')
        yield* term.press('return')
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.tools !== null, 'the list after the check')

        // The wider frame the one rule and its scope still fit on, before the second check replaces it.
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide list')
        yield* record('list-wide', wide)
        yield* term.resize(80, 24)
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 80, 'the narrow list')

        yield* term.type('c')
        yield* frameMatching(frames, seen => inForm(seen, 'policies.check') && seen.model.width === 80, 'the check form again')
        yield* fill(term, 'shell.run', '"command":"git status --short"')
        yield* term.press('return')
        const allowed = yield* frameMatching(frames, seen => shows(seen, 'policies.check') && !seen.text.includes('denied by'), 'the check that is not denied')
        assert.include(allowed.text, 'allowed', 'a call whose arguments do not match the rule is not denied')
        yield* snapshot('policies-check-arguments-allowed', allowed)
        yield* record('check-allowed', allowed)

        // Nothing ran: the tool the two checks named was never called, and each check carried its own arguments.
        const all = yield* Ref.get(calls)
        assert.deepStrictEqual(
          all.filter(call => call.operation.startsWith('shell.')),
          [],
          'the dry run never called the checked operation',
        )
        assert.deepStrictEqual(
          all.filter(call => call.operation === 'policies.check').map(call => call.input),
          [
            { tool: 'shell.run', arguments: { command: 'git push --force' } },
            { tool: 'shell.run', arguments: { command: 'git status --short' } },
          ],
          'both checks carried the arguments the form held',
        )

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    60_000,
  )
})
