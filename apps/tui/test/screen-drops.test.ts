import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import type { Connection } from '@notrecode/sdk/client'
import { Effect, Fiber, Layer, type Scope, Schema } from 'effect'
import { KeyAgreement, SecureRandom } from 'effect/crypto'
import { Base64, Base64Url } from 'effect/encoding'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome, type Seen } from './harness.ts'
import { frameMatching } from './screen-frames.ts'

/**
 * The Drops screen: the plugin's own `tui/drops` module, opened through `/drops` in the real TUI loop, over a real kernel
 * and the real drop plugin. One thread receives a text, a file and a sealed secret, all sent by this installation to
 * itself, so every row is both received and sent and every key has a row it may act on.
 *
 * The point the frames prove is the seal: the secret's value is in `secrets.set`'s store and in the sealed envelope, and
 * nowhere on the screen — before `a`, after `a`, in any snapshot. Only its alias shows, and `a` runs once: a second
 * attempt on the accepted row is refused, which is how the test counts the invocation without a spy.
 */

await loadedBoot()

/** Ids are minted per run, so the snapshots keep the frame's shape with them folded; drop ids this test picks are stable. */
const clean = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, '<id>')

const snapshot = (name: string, seen: Seen) =>
  Effect.promise(() => expect(clean(seen.text)).toMatchFileSnapshot(`./__screens__/flow-${name}-${seen.model.width}x${seen.model.height}.txt`))

const settled = (seen: Seen) => seen.model.connection === 'ready'
const screenOf = (seen: Seen) => (seen.model.overlay._tag === 'Screen' && seen.model.overlay.id === 'drops' ? seen.model.overlay : undefined)
const inScreen = (seen: Seen) => (screenOf(seen)?.rows.length ?? 0) > 0 && settled(seen)
/** The armed confirmation the picked row waits on: `null` until a key that changes something is pressed once. */
const arming = (seen: Seen) => (screenOf(seen)?.confirming ?? null) !== null && settled(seen)
const shows = (seen: Seen, operation: string, text: string) =>
  settled(seen) && seen.model.overlay._tag === 'OpResult' && seen.model.overlay.operation === operation && seen.text.includes(text)

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The value sealed into the drop: it must not appear in a frame, so every frame is asserted against it by name. */
const secretValue = 'correct-horse-battery-staple'

const textId = 'drp_0123456789abcdef'
const fileId = 'drp_0123456789abcdeg'
const secretId = 'drp_0123456789abcdeh'

/** The three drops, in the order the screen shows them: same creation tick, so the screen orders them by id. */
const text = 'meet at the pier at 9'

/** WebCrypto's key agreement, with the randomness it draws from: nothing here is a stand-in. */
const cryptoLayer = KeyAgreement.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

/** An X25519 pair, generated with the real WebCrypto layer: the private half becomes this installation's DROP_KEY. */
const keyPair = Effect.gen(function* () {
  const agreement = yield* KeyAgreement.KeyAgreement
  const pair = yield* agreement.generateKeyPair(KeyAgreement.x25519)

  return {
    privateKey: Base64Url.encode(yield* KeyAgreement.toBytes(pair.privateKey)),
    publicKey: Base64Url.encode(yield* KeyAgreement.toBytes(pair.publicKey)),
  }
}).pipe(Effect.provide(cryptoLayer))

const Thread = Schema.Struct({ id: Schema.String })

/**
 * Everything the screen works on, through the same operations a person's other channels use: this installation's drop key
 * is stored as `DROP_KEY`, its public half registered, the secret stored under `DROP_VALUE` (so the plugin seals it to the
 * key that will open it), and three drops sent to the open thread.
 */
const seeded = (options: { readonly connection: Connection; readonly thread: string }) =>
  Effect.gen(function* () {
    const { connection, thread } = options
    const me = yield* connection.participant
    const keys = yield* keyPair
    const invoke = (operation: string, input: Schema.Json) => connection.invokeEncoded(operation, input)
    yield* invoke('secrets.set', { value: keys.privateKey, alias: 'DROP_KEY', replace: true })
    yield* invoke('drop.keys.register', { key: keys.publicKey })
    yield* invoke('secrets.set', { value: secretValue, alias: 'DROP_VALUE', replace: true })
    const target = { kind: 'participant', thread, participant: me.id }
    yield* invoke('drop.send', { id: textId, target, payload: { kind: 'text', text }, note: 'the meetup' })
    yield* invoke('drop.send', {
      id: fileId,
      target,
      payload: { kind: 'file', base64: Base64.encode(new TextEncoder().encode('#!/bin/sh\nrm -rf /tmp/build\n')), name: 'deploy.sh' },
      note: 'the deploy script',
    })
    yield* invoke('drop.send', { id: secretId, target, payload: { kind: 'secret', ref: 'secret:DROP_VALUE' }, note: 'the wifi password' })

    return me
  })

/** The TUI, its terminal and its frames on one scratch home with the drop plugin on (or off for the gated case). */
const boot = (options: { readonly drop: boolean; readonly columns: number; readonly rows: number }) =>
  Effect.gen(function* () {
    // The secrets go to the scratch home's 0600 file, never the host keyring a desktop session exposes: the frames show the store.
    const home = yield* scratchHome({
      // The drop plugin ships off, and it needs membership (a paired device is a member) which is off too.
      plugins: {
        builtin: {
          inbox: { enabled: false },
          members: { enabled: true },
          drop: { enabled: options.drop },
          'secret-stores': { config: { writeTo: 'file' } },
        },
      },
    })
    const connection = yield* bootedConnection({
      home,
      project: null,
      capabilities: ['models', 'agent-loop'],
      scripted: [{ text: ['Ready.'] }],
    })
    yield* Effect.addFinalizer(() => connection.close)
    const term = yield* makeTestTerminal({ columns: options.columns, rows: options.rows })
    const frames = yield* makeFrames
    const tui = yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(
      Effect.provideService(Terminal.Terminal, term.terminal),
      Effect.forkScoped,
    )
    yield* frameMatching(frames, settled, 'the ready runtime')

    return { connection, term, frames, tui }
  })

/** `/drops` typed into the composer: Enter runs the screen row the slash menu names. */
const openDrops = (term: Effect.Success<ReturnType<typeof boot>>['term'], frames: Effect.Success<ReturnType<typeof boot>>['frames']) =>
  Effect.gen(function* () {
    yield* term.type('/drops')
    yield* term.press('return')
    return yield* frameMatching(frames, inScreen, 'the drops screen')
  })

/** The row a key acts on: the cursor moves to it by key, so a new row above never shifts what the test presses. */
const pick = (
  term: Effect.Success<ReturnType<typeof boot>>['term'],
  frames: Effect.Success<ReturnType<typeof boot>>['frames'],
  key: string,
): Effect.Effect<Seen> =>
  Effect.gen(function* () {
    for (let step = 0; step < 12; step++) {
      const seen = yield* frameMatching(frames, inScreen, 'the screen')
      const screen = screenOf(seen)
      if (screen === undefined) return yield* Effect.die(new Error(`left the drops screen before picking ${key}`))
      const index = screen.rows.findIndex(row => row.key === key)
      assert.notStrictEqual(index, -1, `the screen has no row ${key}:\n${seen.text}`)
      if (screen.index === index) return seen
      const from = screen.index
      yield* term.press(index > from ? 'down' : 'up')
      yield* frameMatching(frames, latest => screenOf(latest)?.index !== from, 'the cursor')
    }
    return yield* Effect.die(new Error(`could not pick ${key}`))
  })

describe('the drops screen', () => {
  live(
    'lists what arrived and what it sent, opens a text and a file, and accepts a sealed secret without ever showing its value',
    () =>
      Effect.gen(function* () {
        const { connection, term, frames, tui } = yield* boot({ drop: true, columns: 80, rows: 24 })
        const thread = yield* connection
          .invokeEncoded('threads.create', { title: 'drops' })
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Thread)), Effect.orDie)
        const me = yield* seeded({ connection, thread: thread.id })

        const opened = yield* openDrops(term, frames)
        assert.include(opened.text, 'Drops · received', 'the header names the first section, and the six rows fill it')
        assert.include(opened.text, '● text · the meetup', 'a text row says what it is and the sender’s note')
        assert.include(opened.text, '● file · deploy.sh', 'a file row names the file')
        assert.include(opened.text, 'secret · secret:DROP_0123456789ABC', 'a secret row shows only the alias it is stored under')
        assert.include(opened.text, `from ${me.id}`, 'a received row says who sent it')
        assert.include(opened.text, `to ${me.id}`, 'and a sent row says where it went, in the same list')
        assert.notInclude(opened.text, secretValue, 'the list is metadata only: the value is not on the screen')
        assert.include(opened.text, '[⏎] Open', 'the footer names the keys the picked row allows')
        yield* snapshot('drops', opened)

        // Enter on the text row shows the text: `drop.open` is the only read that carries it.
        yield* pick(term, frames, `inbox:${textId}`)
        yield* term.press('return')
        const shownText = yield* frameMatching(frames, seen => shows(seen, 'drop.open', text), 'the opened text')
        assert.include(shownText.text, 'drop.open', 'the result names the operation it ran')
        yield* snapshot('drops-text', shownText)

        // Esc goes back to the list, where the cursor stays on the row it was opened from.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the list again')

        // The file names itself, says where its bytes are saved from, and warns that a script never opens by itself.
        yield* pick(term, frames, `inbox:${fileId}`)
        yield* term.press('return')
        const shownFile = yield* frameMatching(frames, seen => shows(seen, 'drop.open', 'deploy.sh'), 'the opened file')
        yield* snapshot('drops-file', shownFile)
        assert.include(shownFile.text, 'notre drop open drp_0123456789abcdeg --save <dir>', 'a terminal writes no file itself, so the frame names the command')
        assert.include(shownFile.text, 'this type never opens by itself', 'the risky-file warning is the web panel’s own')

        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the list again')

        // A sealed secret: `a` arms, the second press runs `drop.accept` once, and the frame answers only its reference.
        yield* pick(term, frames, `inbox:${secretId}`)
        yield* term.type('a')
        const armed = yield* frameMatching(frames, arming, 'the armed acceptance')
        assert.include(armed.text, 'press a again to run it', 'the first press runs nothing')
        assert.notInclude(armed.text, secretValue, 'the value is not on the screen while the acceptance is armed')
        yield* snapshot('drops-arm', armed)

        yield* term.type('a')
        const accepted = yield* frameMatching(frames, seen => shows(seen, 'drop.accept', 'secret:DROP_0123456789ABCDEH'), 'the accepted secret')
        assert.include(accepted.text, 'drop.accept', 'the result names the operation it ran')
        assert.notInclude(accepted.text, secretValue, 'accept answers the reference, never the value')
        yield* snapshot('drops-accepted', accepted)

        // Back to the list: the row now reads accepted, which only happens once `secrets.set` wrote the value. At 80
        // columns the alias is cut, so the wait names the part of it the row keeps.
        yield* term.press('escape')
        const reloaded = yield* frameMatching(frames, seen => inScreen(seen) && seen.text.includes('✓ secret · secret:DROP_0123456789ABC'), 'the accepted row')
        assert.include(reloaded.text, 'accepted')
        assert.notInclude(reloaded.text, secretValue)
        yield* snapshot('drops-reloaded', reloaded)

        // A second acceptance is refused, so the first one ran exactly once: `drop.accept` deleted the account's
        // envelope, and what is left is a row whose secret is already in the store.
        yield* term.type('a')
        yield* frameMatching(frames, arming, 'the armed acceptance')
        yield* term.type('a')
        const refused = yield* frameMatching(frames, seen => shows(seen, 'drop.accept', 'drop.accept failed'), 'the second acceptance')
        assert.notInclude(refused.text, secretValue)
        yield* snapshot('drops-refused', refused)

        // Esc leaves the result for the list, Esc again closes it, then ctrl+q quits: a key inside an overlay stays there.
        yield* term.press('escape', 'escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    // Boots a runtime with SQLite and runs the TUI's real loop: about 4 s here, more when the machine is loaded.
    40_000,
  )

  live(
    'reads the same two boxes at 120x40, where a row fits on one line',
    () =>
      Effect.gen(function* () {
        const { connection, term, frames, tui } = yield* boot({ drop: true, columns: 120, rows: 40 })
        const thread = yield* connection
          .invokeEncoded('threads.create', { title: 'drops' })
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Thread)), Effect.orDie)
        yield* seeded({ connection, thread: thread.id })

        const opened = yield* openDrops(term, frames)
        assert.include(opened.text, 'Drops · received · 6', 'six rows: three received and the same three sent')
        assert.include(opened.text, 'secret · secret:DROP_0123456789ABCDEH', 'at 120 columns the whole alias fits')
        assert.include(opened.text, 'one-time', 'a secret is a one-time drop')
        assert.notInclude(opened.text, secretValue, 'the value is not on the screen at any width')
        yield* snapshot('drops', opened)

        yield* pick(term, frames, `outbox:${fileId}`)
        yield* term.press('return')
        const shown = yield* frameMatching(frames, seen => shows(seen, 'drop.open', 'deploy.sh'), 'the opened file')
        yield* snapshot('drops-file', shown)

        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the list again')

        // `d` arms on the received secret and clears its payload: the row it leaves keeps the metadata only.
        yield* pick(term, frames, `inbox:${secretId}`)
        yield* term.type('d')
        yield* frameMatching(frames, arming, 'the armed decline')
        yield* term.type('d')
        const declined = yield* frameMatching(frames, seen => shows(seen, 'drop.decline', 'declined'), 'the declined secret')
        assert.notInclude(declined.text, secretValue)
        yield* snapshot('drops-declined', declined)

        // `x` revokes what this installation sent, after a second press.
        yield* term.press('escape')
        yield* frameMatching(frames, inScreen, 'the list again')
        yield* pick(term, frames, `outbox:${textId}`)
        yield* term.type('x')
        yield* frameMatching(frames, arming, 'the armed revoke')
        yield* term.type('x')
        const revoked = yield* frameMatching(frames, seen => shows(seen, 'drop.revoke', 'revoked'), 'the revoked text')
        yield* snapshot('drops-revoked', revoked)

        // Both rows are crossed out in the list now: nothing is left to open, and the value never was on the screen.
        yield* term.press('escape')
        const closed = yield* frameMatching(
          frames,
          seen => inScreen(seen) && seen.text.includes('✗ text · the meetup') && seen.text.includes('✗ secret · secret:DROP_0123456789ABCDEH'),
          'the closed rows',
        )
        assert.notInclude(closed.text, secretValue)
        yield* snapshot('drops-closed', closed)

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    40_000,
  )

  live(
    'says how to turn the plugin on when it is off, instead of an empty list',
    () =>
      Effect.gen(function* () {
        const { term, frames, tui } = yield* boot({ drop: false, columns: 80, rows: 24 })
        yield* term.type('/drops')
        yield* term.press('return')
        // The screen opens (a local install always lists a plugin's screen) and its read names the command that fixes it.
        const refused = yield* frameMatching(frames, seen => settled(seen) && seen.text.includes('drop.list'), 'the gated screen')
        yield* snapshot('drops-off', refused)
        assert.include(refused.text, 'drop.list is not registered in this generation', 'the screen says which operation is missing')
        const error = refused.model.overlay._tag === 'Screen' ? refused.model.overlay.error : ''
        assert.include(error, 'plugins.enable', 'and the recovery, past the frame’s edge, is the command that enables it')

        yield* term.press('escape', 'ctrl+q')
        yield* Fiber.join(tui)
      }),
    40_000,
  )
})
