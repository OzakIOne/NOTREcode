import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { SessionCarry } from '../src/session-carry.ts'

/**
 * Owner 2026-12-11: a timeout moved a thread to another Claude account, whose profile lacked the session, and the agent
 * forgot what it was doing. The session is carried on disk, with Claude Code's own layout.
 */
const project = '-work-thread-1'

const profiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-session-carry-' })
  const from = path.join(root, 'claude-a')
  const to = path.join(root, 'claude-b')
  yield* fs.makeDirectory(path.join(from, 'projects', project, 'sess-1', 'subagents'), { recursive: true })
  yield* fs.writeFileString(path.join(from, 'projects', project, 'sess-1', 'subagents', 'agent-1.jsonl'), '{"sub":1}\n')
  return { fs, path, from, to, sessionId: 'sess-1', target: path.join(to, 'projects', project, 'sess-1.jsonl') }
})

describe('carrying a Claude Code session to another profile', () => {
  it.effect('copies the complete records and the side folder under the same project, leaving the source in place', () =>
    Effect.gen(function* () {
      const setup = yield* profiles
      const source = setup.path.join(setup.from, 'projects', project, 'sess-1.jsonl')
      yield* setup.fs.writeFileString(source, '{"a":1}\n{"b":2}\n{"half')
      const result = yield* SessionCarry.claude(setup)
      assert.isTrue(result.carried)
      assert.strictEqual(yield* setup.fs.readFileString(setup.target), '{"a":1}\n{"b":2}\n', 'a half-written last record is left out')
      assert.strictEqual(yield* setup.fs.readFileString(setup.path.join(setup.to, 'projects', project, 'sess-1', 'subagents', 'agent-1.jsonl')), '{"sub":1}\n')
      assert.isTrue(yield* setup.fs.exists(source))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps a copy that extends the source, and replaces one that does not', () =>
    Effect.gen(function* () {
      const setup = yield* profiles
      yield* setup.fs.writeFileString(setup.path.join(setup.from, 'projects', project, 'sess-1.jsonl'), '{"old":1}\n')
      yield* setup.fs.makeDirectory(setup.path.dirname(setup.target), { recursive: true })
      yield* setup.fs.writeFileString(setup.target, '{"old":1}\n{"newer":2}\n')
      assert.isTrue((yield* SessionCarry.claude(setup)).carried)
      assert.strictEqual(yield* setup.fs.readFileString(setup.target), '{"old":1}\n{"newer":2}\n', 'the session ran on there: kept')
      yield* setup.fs.writeFileString(setup.target, '{"other":1}\n')
      assert.isTrue((yield* SessionCarry.claude(setup)).carried)
      assert.strictEqual(yield* setup.fs.readFileString(setup.target), '{"old":1}\n', 'a copy that diverged is replaced')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect("carries the session's plan files and refuses an id that is not a plain file name", () =>
    Effect.gen(function* () {
      const setup = yield* profiles
      yield* setup.fs.writeFileString(setup.path.join(setup.from, 'projects', project, 'sess-1.jsonl'), '{"a":1}\n')
      yield* setup.fs.makeDirectory(setup.path.join(setup.from, 'todos'))
      yield* setup.fs.writeFileString(setup.path.join(setup.from, 'todos', 'sess-1-agent-sess-1.json'), '[]')
      yield* setup.fs.writeFileString(setup.path.join(setup.from, 'todos', 'sess-2-agent-sess-2.json'), '[]')
      assert.isTrue((yield* SessionCarry.claude(setup)).carried)
      assert.deepStrictEqual(yield* setup.fs.readDirectory(setup.path.join(setup.to, 'todos')), ['sess-1-agent-sess-1.json'])
      const escaped = yield* SessionCarry.claude({ ...setup, sessionId: '../../etc' })
      assert.isFalse(escaped.carried)
      assert.include(escaped.detail, 'not a plain file name')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('says why when the source profile holds no such session', () =>
    Effect.gen(function* () {
      const setup = yield* profiles
      const result = yield* SessionCarry.claude({ ...setup, sessionId: 'sess-missing' })
      assert.isFalse(result.carried)
      assert.include(result.detail, 'no session sess-missing')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
