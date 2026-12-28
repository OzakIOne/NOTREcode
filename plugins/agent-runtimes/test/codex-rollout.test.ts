import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, FileSystem, Option, Stream } from 'effect'
import { CodexRollout } from '../src/codex-rollout.ts'
import { Spend } from '@notrecode/agent-runtime-contracts/spend'

/** A Codex home whose one session ended a turn on this running total, as codex-cli 0.179 writes it. */
const homeWith = (total: Record<string, number>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const codexHome = yield* fs.makeTempDirectoryScoped()
    const day = `${codexHome}/sessions/2026/12/24`
    yield* fs.makeDirectory(day, { recursive: true })
    const lines = [
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total } } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } },
    ]
    yield* fs.writeFileString(`${day}/rollout-2026-12-24T10-00-00-ses-1.jsonl`, lines.map(line => `${JSON.stringify(line)}\n`).join(''))

    return { codexHome, sessionId: 'ses-1', file: `${day}/rollout-2026-12-24T10-00-00-ses-1.jsonl` }
  })

describe('codex rollout', () => {
  it.effect('reads what the session wrote to the prompt cache as a part of its input', () =>
    Effect.gen(function* () {
      const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, cache_write_input_tokens: 60, output_tokens: 10 })
      const spent = { inputTokens: 100, outputTokens: 10, cachedTokens: 40, cacheWriteTokens: 60, costMicros: 0 }
      assert.deepStrictEqual(Option.getOrNull(yield* CodexRollout.sessionSpent(session)), {
        _tag: 'Usage',
        provider: 'codex',
        model: null,
        ...spent,
        ledger: 'session',
      })
      assert.deepStrictEqual(yield* CodexRollout.lastTurn(session), { turnId: 'turn-1', spent })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('still reads a session of a CLI that names no cache writes', () =>
    Effect.gen(function* () {
      const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 })
      assert.deepStrictEqual((yield* CodexRollout.lastTurn(session))?.spent, { inputTokens: 100, outputTokens: 10, cachedTokens: 40, costMicros: 0 })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('finds the running total before an answer longer than the end that is read first', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 })
      const answer = JSON.stringify({ type: 'response_item', payload: { type: 'message', text: 'x'.repeat(300 * 1024) } })
      yield* fs.writeFileString(session.file, `${answer}\n`, { flag: 'a' })
      assert.include(Option.getOrNull(yield* CodexRollout.sessionSpent(session)), { inputTokens: 100, outputTokens: 10 })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('stops reading at the newest total behind a long answer', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 })
      const last = yield* fs.readFileString(session.file)
      yield* fs.truncate(session.file, 4 * 1024 * 1024)
      yield* fs.writeFileString(session.file, `\n${last}${'x'.repeat(300 * 1024)}\n`, { flag: 'a' })
      let bytes = 0
      const spent = yield* CodexRollout.sessionSpent(session).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          stream: (path, options) =>
            fs.stream(path, options).pipe(
              Stream.tap(chunk =>
                Effect.sync(() => {
                  bytes += chunk.byteLength
                }),
              ),
            ),
        }),
      )
      assert.include(Option.getOrNull(spent), { inputTokens: 100, outputTokens: 10 })
      assert.isAbove(bytes, 256 * 1024)
      assert.isAtMost(bytes, 512 * 1024)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('reads the total of a session longer than one text can hold', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 })
      const last = yield* fs.readFileString(session.file)
      // A hole, so the file takes no room on disk: Node refuses a text over 512 MiB, so reading it whole finds nothing.
      yield* fs.truncate(session.file, 600 * 1024 * 1024)
      yield* fs.writeFileString(session.file, `\n${last}`, { flag: 'a' })
      assert.include(Option.getOrNull(yield* CodexRollout.sessionSpent(session)), { inputTokens: 100, outputTokens: 10 })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

const said = (text: string, phase: string) => ({
  type: 'event_msg',
  payload: { type: 'item_completed', item: { type: 'AgentMessage', phase, content: [{ type: 'Text', text }] } },
})
const requested = (tokens: number) => ({
  type: 'event_msg',
  payload: {
    type: 'token_count',
    info: {
      total_token_usage: { input_tokens: 900_000, cached_input_tokens: 0, output_tokens: 10 },
      last_token_usage: { input_tokens: tokens },
      model_context_window: 258_400,
    },
  },
})

describe('the size of the latest Codex request', () => {
  /** A session and a way to write on in its file. */
  const growing = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const session = yield* homeWith({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 })

    return { ...session, append: (text: string) => fs.writeFileString(session.file, text, { flag: 'a' }) }
  })
  const line = (value: ReturnType<typeof requested> | ReturnType<typeof said>) => `${JSON.stringify(value)}\n`

  it.live('is the request, not the running total, and a half-written line is read once it is whole', () =>
    Effect.gen(function* () {
      const { append, codexHome, sessionId } = yield* growing
      const size = CodexRollout.sizes(codexHome)
      assert.isNull(yield* size({ sessionId, answer: null }), 'a CLI that names no request size')
      yield* append(line(requested(152_806)))
      assert.deepStrictEqual(yield* size({ sessionId, answer: null }), { tokens: 152_806, window: 258_400 })
      const next = line(requested(152_967))
      yield* append(next.slice(0, 200))
      assert.strictEqual((yield* size({ sessionId, answer: null }))?.tokens, 152_806)
      yield* append(next.slice(200))
      assert.strictEqual((yield* size({ sessionId, answer: null }))?.tokens, 152_967)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('waits for the final answer to get its own, and never for what the agent says along the way', () =>
    Effect.gen(function* () {
      const real = yield* FileSystem.FileSystem
      const { append, codexHome, sessionId } = yield* growing
      const size = CodexRollout.sizes(codexHome)
      yield* append(line(requested(10)) + line(said('Looking', 'commentary')))
      assert.strictEqual((yield* size({ sessionId, answer: 'Looking' }))?.tokens, 10)

      yield* append(line(said('Done', 'final_answer')))
      // The second read of the file is the first one of the wait: the size is written only then.
      const waiting = yield* Deferred.make<void>()
      let reads = 0
      const watched = FileSystem.FileSystem.of({
        ...real,
        stat: path =>
          Effect.andThen(
            Effect.suspend(() => ((reads += 1) === 2 ? Deferred.succeed(waiting, undefined) : Effect.void)),
            real.stat(path),
          ),
      })
      const answered = yield* size({ sessionId, answer: 'Done' }).pipe(Effect.provideService(FileSystem.FileSystem, watched), Effect.forkChild)
      yield* Deferred.await(waiting)
      yield* append(line(requested(20)))
      assert.strictEqual((yield* Fiber.join(answered))?.tokens, 20)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('is the one before when the answer never gets its own, and the session waits no second time', () =>
    Effect.gen(function* () {
      const real = yield* FileSystem.FileSystem
      const { append, codexHome, sessionId } = yield* growing
      const size = CodexRollout.sizes(codexHome)
      yield* append(line(requested(10)) + line(said('Done', 'final_answer')))
      assert.strictEqual((yield* size({ sessionId, answer: 'Done' }))?.tokens, 10)
      let reads = 0
      const counted = FileSystem.FileSystem.of({ ...real, stat: path => Effect.suspend(() => ((reads += 1), real.stat(path))) })
      assert.strictEqual((yield* size({ sessionId, answer: 'More' }).pipe(Effect.provideService(FileSystem.FileSystem, counted)))?.tokens, 10)
      assert.strictEqual(reads, 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

describe('what a running total grew by', () => {
  const base = { inputTokens: 1_000, outputTokens: 50, cachedTokens: 600, cacheWriteTokens: 300, costMicros: 7 }
  const total = { inputTokens: 1_500, outputTokens: 70, cachedTokens: 1_000, cacheWriteTokens: 380, costMicros: 9 }

  it('is the difference of the two', () => {
    assert.deepStrictEqual(Spend.since(total, base), { inputTokens: 500, outputTokens: 20, cachedTokens: 400, cacheWriteTokens: 80, costMicros: 2 })
  })

  it('never counts more cache writes than the turn had input outside the cache', () => {
    // A total kept before Codex's writes were read has none: the session's 380 are not this turn's.
    const { cacheWriteTokens: _unread, ...before } = base
    assert.strictEqual(Spend.since(total, before).cacheWriteTokens, 100)
  })
})
