import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import {
  type Checkpoint,
  type CheckpointDiffResult,
  checkpointsDiff,
  checkpointsList,
  checkpointsRewind,
  checkpointOperations,
  type RewindResult,
} from '@maocode/checkpoints/contracts'
import { contribute, definePlugin } from '@maocode/kernel'
import { localConnection } from '@maocode/sdk'
import { threadsCreate } from '@maocode/threads/contracts'
import { Effect, Fiber, FileSystem, Path, Ref, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * What the Checkpoints screen says about the patch it holds, in the three ways `checkpoints.diff` can answer: the patch
 * was cut at the size bound, nothing changed at all, or the files changed while the checkpoint holds no patch for them.
 * The first two are different claims and must never collapse into one, and reading more is a read-only next step, never
 * a rewind (`mao checkpoints diff --thread <thread> --checkpoint <id> --max-bytes <n>`, which the help calls read-only).
 */

const artifacts = process.env['NOTRECODE_SCREENSHOTS'] === '1'

interface Evidence {
  readonly name: string
  readonly seen: Seen
}

const checkpoint = (change: Pick<Checkpoint, 'id' | 'messageSeq' | 'runId' | 'kind' | 'label'> & Partial<Checkpoint>): Checkpoint => ({
  threadId: 't-1',
  project: '/p/maocode',
  workspacePath: '/p/maocode-threads/thread-t-1',
  jjOperationId: null,
  jjChangeId: null,
  jjCommitId: null,
  repos: [],
  fileCount: 0,
  byteCount: 0,
  truncated: false,
  createdAt: 1_700_000_000_000,
  ...change,
})

/** One turn checkpoint, the row `d` reads the diff of. */
const checkpoints: ReadonlyArray<Checkpoint> = [checkpoint({ id: 'cp2', messageSeq: 4, runId: 'run-2', kind: 'jj', label: null })]

const files: CheckpointDiffResult['files'] = [
  { path: 'apps/tui/src/app/screens/checkpoints.ts', change: 'added', additions: 42, deletions: 0 },
  { path: 'apps/tui/src/app/view.ts', change: 'modified', additions: 3, deletions: 1 },
]

const patch = [
  'diff --git a/apps/tui/src/app/view.ts b/apps/tui/src/app/view.ts',
  '--- a/apps/tui/src/app/view.ts',
  '+++ b/apps/tui/src/app/view.ts',
  '@@ -1 +1,2 @@',
  '-old',
  '+new',
].join('\n')

const diffOf = (overrides: Partial<CheckpointDiffResult>): CheckpointDiffResult => ({
  checkpointId: 'cp2',
  threadId: 't-1',
  messageSeq: 4,
  files,
  truncated: false,
  patch: '',
  patchTruncated: false,
  conversation: { newMessages: 2, latestSeq: 6, truncated: false },
  ...overrides,
})

/** The cut patch: the files changed, and the patch the view was given stops short. */
const cutPatch = diffOf({ patch, patchTruncated: true })

/** No file, no message, no patch: the one answer that is genuinely nothing changed. */
const emptyDiff = diffOf({ files: [], conversation: { newMessages: 0, latestSeq: null, truncated: false } })

/** Files changed while the checkpoint holds no patch for them: a missing detail, not a missing change. */
const filesWithoutPatch = diffOf({ conversation: { newMessages: 0, latestSeq: null, truncated: false } })

/** The three answers, in the order the screen reads them, one per `d` press. */
const answerAt = (turn: number): CheckpointDiffResult => {
  switch (turn % 3) {
    case 0:
      return cutPatch
    case 1:
      return emptyDiff
    default:
      return filesWithoutPatch
  }
}

/** The real contracts, answering each `checkpoints.diff` with the next of `answers` and recording what the TUI sent. */
const fixture = (calls: Ref.Ref<ReadonlyArray<string>>) => {
  const answer = <A extends Schema.Json>(operation: string, output: A) =>
    Effect.andThen(
      Ref.update(calls, all => [...all, operation]),
      Effect.succeed(output),
    )
  return definePlugin({
    id: 'checkpoint-hints-fixture',
    version: '0.1.0',
    operations: checkpointOperations,
    setup: Effect.gen(function* () {
      const turn = yield* Ref.make(0)
      const next = Effect.map(
        Ref.getAndUpdate(turn, index => index + 1),
        answerAt,
      )
      return [
        contribute(checkpointsList).impl({
          name: 'checkpoint-hints-fixture',
          run: () =>
            Effect.andThen(
              Ref.update(calls, all => [...all, 'checkpoints.list']),
              Effect.succeed([...checkpoints]),
            ),
        }),
        contribute(checkpointsDiff).impl({ name: 'checkpoint-hints-fixture', run: () => Effect.andThen(next, output => answer('checkpoints.diff', output)) }),
        contribute(checkpointsRewind).impl({
          name: 'checkpoint-hints-fixture',
          run: () => answer<RewindResult>('checkpoints.rewind', { checkpointId: 'cp2', files: null, conversation: null }),
        }),
      ]
    }),
  })
}

const settled = (seen: Seen) => seen.model.context !== null
const inScreen = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'checkpoints' && seen.text.includes('⟲') && settled(seen)
const shows = (seen: Seen) => seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === 'checkpoints.diff' && settled(seen)

/** The result's own payload, so a claim about wording is read before the view wraps it. */
const payload = (seen: Seen): string => (seen.model.overlay._tag === 'OpResult' ? seen.model.overlay.text : '')

/** The frames, under `apps/tui/artifacts/h3-checkpoint-diff.txt`: both sizes, one block per outcome. */
const record = (evidence: ReadonlyArray<Evidence>) =>
  Effect.gen(function* () {
    if (!artifacts) return
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const header = ['$ mao tui, scratch home, scripted model; checkpoints.diff answered three ways, frames at 80x24 and the cut patch at 120x40', ''].join('\n')
    const body = evidence.map(entry => `${entry.name}\n${entry.seen.text.trimEnd()}\n`).join('\n')
    yield* fs.writeFileString(path.join(import.meta.dirname, '..', 'artifacts', 'h3-checkpoint-diff.txt'), header + body)
  })

/** A real clock: the TUI's own frames are the signal a wait needs, so a timer here only ever bounds a failure. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('the checkpoint diff result', () => {
  live(
    'names a cut patch and a missing one as incomplete, says when nothing changed, and offers the read-only read',
    () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<string>>([])
        const home = yield* scratchHome({ plugins: { builtin: { inbox: { enabled: false } } } })
        const connection = localConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['Ready.'] }],
          plugins: [fixture(calls)],
        })
        yield* Effect.addFinalizer(() => connection.close)
        const thread = yield* connection.invoke(threadsCreate, { title: 'Fix the watcher test' })

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )
        yield* frameMatching(frames, seen => seen.model.connection === 'ready' && seen.text.includes('Fix the watcher test'), 'the sidebar thread')
        yield* term.press('shift+tab', 'shift+tab', 'return')
        yield* frameMatching(frames, seen => seen.model.selected === thread.id, 'the opened thread')
        yield* term.type('/checkpoints')
        yield* term.press('return')
        yield* frameMatching(frames, inScreen, 'the checkpoint rows')

        // A cut patch: the counts stay, the view says it is incomplete, and the way to read more is the read-only CLI.
        yield* term.type('d')
        const cut = yield* frameMatching(frames, shows, 'the diff result')
        assert.include(cut.text, '2 files, +45 −1 · 2 messages after', 'the file counts and message count survive the cut')
        assert.include(payload(cut), '… the patch was cut at the size bound: this view is incomplete.')
        assert.include(payload(cut), 'read-only next step:')
        assert.include(payload(cut), 'mao checkpoints diff --thread t-1 --checkpoint cp2 --max-bytes 5000000')
        assert.notInclude(payload(cut), 'rewind', 'a cut patch is never read by rewinding')
        assert.notInclude(payload(cut), 'narrow the work')

        // Nothing changed: no file, no message, no cut, so the view says exactly that.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.type('d')
        const nothing = yield* frameMatching(frames, shows, 'the empty diff')
        assert.include(nothing.text, '0 files, +0 −0 · 0 messages after', 'the zero counts stay, and are what the sentence reads')
        assert.include(payload(nothing), 'nothing changed since this checkpoint: no file and no message.')
        assert.notInclude(payload(nothing), 'read-only next step:', 'nothing to read more of, so no command is promised')

        // Files changed but the checkpoint holds no patch for them: a claim about the files, never "nothing changed".
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.type('d')
        const missing = yield* frameMatching(frames, shows, 'the missing patch')
        assert.include(missing.text, '2 files, +45 −1 · 0 messages after', 'the changed files and their counts are still the answer')
        assert.notInclude(payload(missing), 'nothing changed', 'files did change; only their patch is absent')
        assert.include(payload(missing), '… this diff is incomplete: the checkpoint holds no patch for these files.')
        assert.include(payload(missing), 'mao checkpoints diff --thread t-1 --checkpoint cp2')
        assert.notInclude(payload(missing), 'rewind')

        // The same cut patch at the wide size, so both evidence sizes carry the hint.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the screen after esc')
        yield* term.resize(120, 40)
        yield* frameMatching(frames, seen => inScreen(seen) && seen.model.width === 120, 'the wide frame')
        yield* term.type('d')
        const wide = yield* frameMatching(frames, seen => shows(seen) && seen.model.width === 120, 'the wide diff result')
        assert.include(wide.text, 'this view is incomplete', 'the wide frame names the cut too')

        yield* record([
          { name: '1. 80x24 · the patch was cut: the counts stay, the view says it is incomplete and names the read-only read', seen: cut },
          { name: '2. 80x24 · nothing changed: no file, no message, no cut', seen: nothing },
          { name: '3. 80x24 · files changed and the checkpoint holds no patch: not "nothing changed"', seen: missing },
          { name: '4. 120x40 · the cut patch at the wide size', seen: wide },
        ])

        // The screen read the diff the key asked for, three times, and its own key still does everything else.
        assert.deepStrictEqual(yield* Ref.get(calls), [
          'checkpoints.list',
          'checkpoints.diff',
          'checkpoints.list',
          'checkpoints.diff',
          'checkpoints.list',
          'checkpoints.diff',
          'checkpoints.list',
          'checkpoints.diff',
        ])
        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop through four diff results: about 3 s here.
    30_000,
  )
})
