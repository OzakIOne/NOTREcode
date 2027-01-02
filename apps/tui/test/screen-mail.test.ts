import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Fiber, Schema, type Scope } from 'effect'
import * as Terminal from 'effect/Terminal'
import { TuiControl } from '../src/app/ui-control.ts'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Mail screen (VISION 3.24, the TUI half of agent mail): `/mail` lists the messages agents and people sent each other
 * with their delivery state, Enter reads one, and `r` answers it through `agents.send`, the same operation an agent uses
 * with `replyTo`. Nothing is mocked: the real agent-mail plugin records the mail and the real threads plugin holds the
 * thread it lands in.
 */

await loadedBoot()

/**
 * Mails are minted per run: the snapshots keep the frame's shape, with ids folded to `<id>` and the lifecycle stamps to
 * `<time>` (the exact instants are asserted in `mail-lifecycle.test.ts`, which reads them from the mail itself).
 */
const clean = (text: string) =>
  text
    .replace(/●/gu, ' ')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/gu, '<time>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')
    .replace(/[0-9a-f]{6,}[0-9a-f-]*…/gu, '<id>…')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

/** What one mail row of `agents.read` says, read back through the screen's own contract. */
const MailRow = Schema.Struct({ id: Schema.String, replyTo: Schema.NullOr(Schema.String), state: Schema.String, body: Schema.String })

const settled = (seen: Seen) => seen.model.connection === 'ready'
const inMail = (seen: Seen) => seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'mail' && seen.model.overlay.rows.length >= 1 && settled(seen)
const inForm = (seen: Seen) => seen.model.overlay._tag === 'OpForm' && settled(seen)
/** The one mail Enter opened: the result view of the screen's read action. */
const inRead = (seen: Seen, state: string) => seen.model.overlay._tag === 'OpResult' && seen.text.includes(state) && settled(seen)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const config = { plugins: { builtin: { inbox: { enabled: false } } } }

const mailBody = 'please triage the flaky test'
const answerBody = 'the parser test: it buffered the last line'

describe('the mail screen', () => {
  live(
    'lists a message with its delivery state, reads it once a turn reached it, and answers it with replyTo',
    () =>
      Effect.gen(function* () {
        // Sending is a person's decision: no command the paired agent channel offers drives the reply form.
        const commands = TuiControl.commands().map(binding => binding.command.id)
        assert.isFalse(
          commands.some(id => /send|form|reply/u.test(id)),
          `the paired channel reaches the reply form: ${commands.join(', ')}`,
        )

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

        // A thread is created by its first message, as a person starts one from the composer.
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

        // A message posted without waking anyone: it sits `delivered` until a turn's prompt actually reaches it.
        yield* connection.invokeEncoded('agents.send', { to: `thread:${threadId}`, body: mailBody, wake: false })

        yield* term.type('/mail')
        yield* frameMatching(frames, seen => seen.text.includes('/mail') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const queued = yield* frameMatching(frames, inMail, 'the mail screen')
        assert.include(queued.text, 'delivered', 'the row names the delivery state')
        assert.include(queued.text, mailBody, 'the row shows what the message says')
        yield* snapshot('mail', queued)
        const mailId = queued.model.overlay._tag === 'Screen' ? (queued.model.overlay.rows[0]?.key ?? '') : ''
        assert.notStrictEqual(mailId, '', 'the row names the message')

        // A turn of the thread reads it: the opening screenshot is what a person saw before that, this one after.
        yield* term.press('escape')
        yield* frameMatching(frames, seen => seen.model.overlay._tag === 'None' && settled(seen), 'the composer')
        yield* term.type('go on then')
        yield* term.press('return')
        yield* frameMatching(
          frames,
          seen => seen.model.run === null && settled(seen) && seen.text.includes('go on then') && seen.text.includes('✓ done'),
          'the turn that read the message',
        )
        yield* term.type('/mail')
        yield* frameMatching(frames, seen => seen.text.includes('/mail') && seen.model.focus === 'composer', 'the slash row')
        yield* term.press('return')
        const read = yield* frameMatching(frames, inMail, 'the mail screen after the turn')
        assert.include(read.text, 'read', 'the prompt reached the message, so it is read')
        yield* snapshot('mail-read', read)

        // Enter reads it: the body, the state, the message it answers, and when it passed each state of its life
        // (`mail-lifecycle.test.ts` asserts the instants themselves; here the frame carries the shape).
        yield* term.press('return')
        const entry = yield* frameMatching(frames, seen => inRead(seen, 'read'), 'the message')
        assert.include(entry.text, mailBody, 'the body is the message, not an envelope')
        for (const line of ['queued <time>', 'delivered <time>', 'read <time>']) {
          assert.include(clean(entry.text), line, `the detail names ${line}`)
        }
        yield* snapshot('mail-entry', entry)

        // `r` answers it through the form the operation declares, the original message already named.
        yield* term.press('escape')
        yield* frameMatching(frames, inMail, 'the mail screen again')
        yield* term.type('r')
        const form = yield* frameMatching(frames, inForm, 'the answer form')
        assert.include(form.text, 'agents.send', 'the form is the send operation')
        assert.include(form.text, mailId, 'the message it answers is filled in')
        yield* snapshot('mail-answer-form', form)

        // The person writes the answer: over the prefilled line, then Enter runs `agents.send` the one time.
        yield* term.press('ctrl+a', 'ctrl+k')
        yield* term.type(JSON.stringify({ body: answerBody, replyTo: mailId }))
        yield* term.press('return')
        const sent = yield* frameMatching(
          frames,
          seen => seen.model.overlay._tag === 'OpResult' && seen.text.includes('agents.send') && settled(seen),
          'the answer sent',
        )
        yield* snapshot('mail-answered', sent)

        // One answer, recorded against the message it answers: the original is answered, the answer names it.
        const mails = Schema.decodeUnknownSync(Schema.Array(MailRow))(yield* connection.invokeEncoded('agents.read', { box: 'all' }))
        assert.strictEqual(mails.length, 2, 'one answer and the message it answers, nothing else')
        const answer = mails.find(mail => mail.body === answerBody)
        assert.strictEqual(answer?.replyTo, mailId, 'the answer names the message it answers')
        assert.strictEqual(mails.find(mail => mail.id === mailId)?.state, 'answered', 'the message it answers is answered')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    90_000,
  )
})
