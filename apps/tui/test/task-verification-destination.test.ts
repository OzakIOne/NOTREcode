import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Contribution, type EachContribution } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { localConnection, type LocalOptions } from '@notrecode/sdk'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Effect, Fiber, FileSystem, Layer, Path, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Paint } from '../src/render/paint.ts'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, maskFrameText, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * What `v` answers (VISION’s “done means checks passed”): a verification result reports the outcome, its receipt and the
 * key that reads the task as it now stands. It never claims where the backlog item went, because the result does not
 * know: a pass moves the item to review under the default policy and to done under `doneWhen: verified`, and the
 * hand-back to the board may itself refuse, leaving the item where it was. The fixture below publishes with
 * `doneWhen: 'verified'` — a person's policy, which an agent may not set — behind a scratch check that exits 0, so a
 * screen that hardcoded “the item moved to review” would be wrong about this task twice over. The failure path is the
 * other half: a check that exits non-zero says the task stayed open.
 */

/** Task ids and the pairing lease are minted per run: the recorded frames fold them, so a rerun rewrites nothing. */
const masked = (text: string) =>
  maskFrameText(text)
    .replace(/b:[0-9a-z]{4}\b/gu, 'b:<id>')
    .replace(/task=[0-9a-z]{4}\b/gu, 'task=<id>')

/** Evidence next to the feature (golden rule 9), written only with `NOTRECODE_SCREENSHOTS=1`, so a run never rewrites it. */
const record = (name: string, seen: Seen) =>
  Effect.gen(function* () {
    if (process.env['NOTRECODE_SCREENSHOTS'] !== '1') return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(import.meta.dirname, '..', 'artifacts', 'g2-task-verification')
    yield* fs.makeDirectory(directory, { recursive: true })
    const suffix = `${seen.model.width}x${seen.model.height}`
    yield* fs.writeFileString(path.join(directory, `${name}-${suffix}.txt`), `${masked(seen.text)}\n`)
    const colored = Paint.frame({ previous: undefined, next: view(seen.model, darkTheme).screen, depth: 'truecolor', cursor: null })
    yield* fs.writeFileString(path.join(directory, `${name}-${suffix}.ansi`), `${masked(colored)}\n`)
  })

const settled = (seen: Seen) => seen.model.connection === 'ready' && seen.model.run === null
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'tasks' && settled(seen)
const shows = (seen: Seen, operation: string) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * tools-core's `shell.run`, with the workspace and the job table its setup needs: this SDK profile declares no `tools`
 * built-in (its capabilities never include one), so the shell a command verification spawns is contributed here. The
 * setup is annotated, not cast: a service the layer leaves unprovided is a type error.
 */
const shellTools = (workspace: string): NonNullable<LocalOptions['plugins']>[number] => {
  const plugin = toolsCorePlugin()
  const setup: Effect.Effect<ReadonlyArray<Contribution | EachContribution>, unknown, Scope.Scope> = Effect.flatMap(
    Layer.build(Layer.mergeAll(NodeServices.layer, Workspace.layer(workspace), ShellJobs.layer)),
    context => Effect.provide(plugin.setup, context),
  )
  return definePlugin({ id: plugin.id, version: plugin.version, operations: plugin.operations ?? [], setup })
}

/** The task-collab built-in is off by default, like the backlog it needs: both are enabled for this installation only. */
const config = {
  plugins: {
    builtin: {
      inbox: { enabled: false },
      // This screen's turn runs on a shell tools stand-in, so the tooling the default ships (the queue, and the
      // `workspace` and `tools` it requires, and the REPL, which requires `tools`) stays off in this home.
      'integration-queue': { enabled: false },
      'cli-repl': { enabled: false },
      backlog: { enabled: true },
      'task-collab': { enabled: true },
    },
  },
}

describe('the result of a task verification', () => {
  live(
    'reports the pass and its receipt and sends the person to Detail, without naming a destination the result does not know',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // The scratch workspace the checks run in: two inert scripts, so neither verification depends on anything the host
        // happens to have. No approval guard is contributed here, so the shell runs unparked.
        yield* fs.writeFileString(path.join(home, 'check.sh'), 'echo "the lockfile matches the manifest"\nexit 0\n')
        yield* fs.writeFileString(path.join(home, 'fail.sh'), 'echo "the changelog entry is missing"\nexit 1\n')
        const connection = localConnection({
          home,
          project: home,
          plugins: [shellTools(home)],
        })
        yield* Effect.addFinalizer(() => connection.close)

        // A person publishes this task, so it may carry `doneWhen: verified`: a passing check marks the item done. The check
        // is a scratch script that exits 0; this connection contributes no approval guard, so the shell runs unparked.
        // SAFETY: `backlog.create` answers the item it created; this test reads the one id it needs.
        const item = (yield* connection.invokeEncoded('backlog.create', { title: 'Bump the lockfile', body: 'The lockfile is the change.' })) as {
          readonly id: string
        }
        yield* connection.invokeEncoded('tasks.publish', {
          item: `b:${item.id}`,
          maxContributors: 1,
          doneWhen: 'verified',
          verification: { _tag: 'Command', command: 'sh check.sh' },
        })
        yield* connection.invokeEncoded('tasks.claim', { task: item.id })
        yield* connection.invokeEncoded('tasks.contribute', { task: item.id, summary: 'lockfile bumped', ref: 'pnpm-lock.yaml' })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')

        yield* term.type('/tasks')
        yield* frameMatching(frames, seen => seen.text.includes('/tasks') && seen.model.focus === 'composer', 'the /tasks row')
        yield* term.press('return')
        const shown = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('Bump the lockfile'), 'the tasks screen')
        assert.include(shown.text, '1/1 contributors · 1 contribution', 'the claim and the work are both counted')

        // `v` asks first, then runs the command verification.
        yield* term.type('v')
        yield* frameMatching(frames, seen => seen.text.includes('any key cancels'), 'the verify confirmation')
        yield* term.type('v')
        const verified = yield* frameMatching(frames, seen => shows(seen, 'tasks.verify'), 'the verification result')
        assert.include(verified.text, 'verification 1 of b:', 'the result names the attempt and the task')
        assert.include(verified.text, 'passed', 'the scratch check exited 0')
        assert.include(verified.text, 'receipt signed and verified', 'the verification is receipted')
        assert.notInclude(verified.text, 'moved to review', 'a pass says nothing about a destination it cannot see')
        assert.notInclude(verified.text, 'moved to done', 'nor about the one this policy did choose')
        assert.include(verified.text, '⏎ on its row reads its state and receipts', 'the result names the key that reads the task as it stands')
        yield* record('task-verified', verified)

        // The item really is Done: `doneWhen: verified` was the publisher's opt-in, applied by the hand-back.
        // SAFETY: `backlog.get` answers the item this test published; this test reads its status and claim.
        const board = (yield* connection.invokeEncoded('backlog.get', { id: item.id })) as {
          readonly item: { readonly status: string; readonly claim: unknown }
        }
        // SAFETY: `backlog.list` answers the board's columns; this test reads the done column's id.
        const columns = (yield* connection.invokeEncoded('backlog.list', {})) as {
          readonly columns: ReadonlyArray<{ readonly id: string; readonly category: string }>
        }
        const done = columns.columns.find(column => column.category === 'done')
        assert.strictEqual(board.item.status, done?.id, 'a verified task leaves the item in the done column')
        assert.isNull(board.item.claim, 'and releases the claim on it')
        // SAFETY: `tasks.get` answers the task this test published; this test reads its state.
        const task = (yield* connection.invokeEncoded('tasks.get', { task: item.id })) as { readonly task: { readonly state: string } }
        assert.strictEqual(task.task.state, 'completed', 'the task itself is completed')

        // The same result at a wider terminal: both sizes are the recorded evidence.
        yield* term.resize(120, 40)
        const wide = yield* frameMatching(frames, seen => shows(seen, 'tasks.verify') && seen.model.width === 120, 'the wide result frame')
        assert.notInclude(wide.text, 'moved to review', 'the wide frame claims no destination either')
        yield* record('task-verified', wide)
        yield* term.resize(80, 24)
        yield* frameMatching(frames, seen => shows(seen, 'tasks.verify') && seen.model.width === 80, 'the result frame again')

        // The failure path stays: a check that exits non-zero keeps the task open, and the result says so.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the result')
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        // SAFETY: `backlog.create` answers the item it created; this test reads the one id it needs.
        const other = (yield* connection.invokeEncoded('backlog.create', { title: 'Ship the changelog', body: 'The entry is the change.' })) as {
          readonly id: string
        }
        yield* connection.invokeEncoded('tasks.publish', {
          item: `b:${other.id}`,
          doneWhen: 'verified',
          verification: { _tag: 'Command', command: 'sh fail.sh' },
        })
        yield* connection.invokeEncoded('tasks.claim', { task: other.id })
        yield* connection.invokeEncoded('tasks.contribute', { task: other.id, summary: 'changelog written' })
        yield* term.type('/tasks')
        yield* frameMatching(frames, seen => seen.text.includes('/tasks') && seen.model.focus === 'composer', 'the /tasks row again')
        yield* term.press('return')
        yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('Ship the changelog'), 'the other task on the screen')
        yield* term.type('v')
        yield* frameMatching(frames, seen => seen.text.includes('any key cancels'), 'its verify confirmation')
        yield* term.type('v')
        const failed = yield* frameMatching(frames, seen => shows(seen, 'tasks.verify'), 'the failing verification result')
        assert.include(failed.text, 'failed', 'the scratch check exited 1')
        assert.include(failed.text, 'the task stayed open, for more contributions', 'a failure says what happens next')
        assert.notInclude(failed.text, 'moved to review', 'nor does a failure claim a move')
        yield* record('task-failed', failed)

        // Escape on a result reopens the screen it came from (reloaded), so the screen itself is the key that closes.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after the failing result')
        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite, publishes two tasks and spawns two verification commands: about 3 s here, more on a loaded machine.
    60_000,
  )
})
