import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The times one message passed through its life, as `agents.mail` keeps them and the Mail screen's Enter shows them: the
 * message is read in the detail before a turn of its thread reads it (queued and delivered, no read) and again after
 * (all three). The stamps are UTC to the millisecond with an explicit `Z`, so a person or an agent comparing two
 * installations reads the same instant.
 */

await loadedBoot()

/** The one instant the frame must name: `Date#toISOString` is UTC, and its trailing `Z` is the explicit marker. */
const stamp = (at: number): string => new Date(at).toISOString()

const Lifecycle = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.Int,
  deliveredAt: Schema.NullOr(Schema.Int),
  readAt: Schema.NullOr(Schema.Int),
})

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inMail = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'mail' && seen.model.overlay.rows.length >= 1 && settled(seen)
const inRead = (seen: Seen) => seen.model.overlay._tag === 'OpResult' && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false } } } }
const mailBody = 'please triage the flaky test'

describe('the times a mail passed through its life', () => {
  live(
    'names queued and delivered in the detail, then read once a turn of its thread read it',
    () =>
      Effect.gen(function* () {
        const home = yield* scratchHome(config)
        const connection = yield* bootedConnection({
          home,
          project: null,
          capabilities: ['models', 'agent-loop'],
          scripted: [{ text: ['noted'] }, { text: ['done'] }, { text: ['done'] }],
        })
        yield* Effect.addFinalizer(() => connection.close)

        const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
        const frames = yield* makeFrames
        const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
          Effect.provideService(Terminal.Terminal, term.terminal),
          Effect.forkScoped,
        )

        yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('no threads yet'), 'the ready runtime')
        yield* term.type('the parser drops the last line')
        yield* term.press('return')
        yield* frameMatching(
          frames,
          seen => seen.model.selected !== null && settled(seen) && seen.model.run === null && seen.text.includes('✓ done'),
          'the thread and its settled turn',
        )
        // SAFETY: `threads.list` answers `{ threads: Thread[] }`; this test reads the one id it created.
        const listed = (yield* connection.invokeEncoded('threads.list', {})) as { readonly threads: ReadonlyArray<{ readonly id: string }> }
        const threadId = listed.threads[0]?.id ?? ''
        assert.notStrictEqual(threadId, '', 'the first message created the thread')

        // Posted without waking anyone: it is delivered, and no turn has had it in a prompt yet.
        const sent = Schema.decodeUnknownSync(Lifecycle)(
          yield* connection.invokeEncoded('agents.send', { to: `thread:${threadId}`, body: mailBody, wake: false }),
        )
        assert.isNotNull(sent.deliveredAt, 'an accepted message is delivered to the thread it was posted to')
        assert.isNull(sent.readAt, 'nothing read it yet')

        yield* term.type('/mail')
        yield* frameMatching(frames, seen => seen.text.includes('/mail') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        yield* frameMatching(frames, inMail, 'the mail screen')
        yield* term.press('return')
        const before = yield* frameMatching(frames, inRead, 'the message before a turn read it')

        assert.include(before.text, `queued ${stamp(sent.createdAt)}`, 'the detail names when the message was accepted, in UTC')
        assert.include(before.text, `delivered ${stamp(sent.deliveredAt ?? 0)}`, 'the detail names when it reached the thread')
        assert.notMatch(before.text, /read \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/u, 'a time that never happened is not named')
        // The stamp is the whole instant: a date without its time, or a local time without `Z`, would read differently
        // on a machine in another zone. The state line names no time, so it is not one of the lines below.
        const named = before.text.split('\n').filter(line => /(?:queued|delivered|read) [^·\s]/u.test(line))
        assert.lengthOf(named, 2, `queued and delivered, and nothing else: ${named.join(' | ')}`)
        for (const line of named) {
          assert.match(line, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/u, `every named time is UTC with an explicit Z: ${line}`)
        }

        // A turn of the thread reads it: the same message, opened again, now names the read too.
        yield* term.press('escape')
        yield* frameMatching(frames, inMail, 'the mail screen again')
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* term.type('go on then')
        yield* term.press('return')
        yield* frameMatching(
          frames,
          seen => seen.model.run === null && settled(seen) && seen.text.includes('go on then') && seen.text.includes('✓ done'),
          'the turn that read the message',
        )

        const read = Schema.decodeUnknownSync(Lifecycle)(yield* connection.invokeEncoded('agents.mail', { id: sent.id }))
        assert.isNotNull(read.readAt, 'the turn had the message in its prompt, so it is read')
        assert.strictEqual(read.createdAt, sent.createdAt, 'the message is the same one, not a copy')
        assert.strictEqual(read.deliveredAt, sent.deliveredAt, 'delivery is stamped once')

        yield* term.type('/mail')
        yield* frameMatching(frames, seen => seen.text.includes('/mail') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        yield* frameMatching(frames, seen => inMail(seen) && seen.text.includes('read'), 'the mail screen after the turn')
        yield* term.press('return')
        const after = yield* frameMatching(frames, inRead, 'the message after the turn')

        assert.include(after.text, `queued ${stamp(read.createdAt)}`, 'the accepted time is the same instant')
        assert.include(after.text, `delivered ${stamp(read.deliveredAt ?? 0)}`, 'the delivered time is the same instant')
        assert.include(after.text, `read ${stamp(read.readAt ?? 0)}`, 'the detail names when a turn read it, in UTC')

        // The body still comes after the lifecycle: Enter reads the message, not an envelope.
        assert.include(after.text, mailBody, 'the body is still there')

        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )
})
