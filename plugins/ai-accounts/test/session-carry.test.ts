import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ClonedCopy } from '@notrecode/host/cloned-copy'
import { Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { SessionCarry } from '../src/session-carry.ts'

/**
 * Owner 2026-12-11: a timeout moved a thread to another Claude account, whose profile lacked the session, and the agent
 * forgot what it was doing. The session is carried on disk, with Claude Code's own layout.
 */
const project = '-work-thread-1'

const profiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-session-carry-' })
  const from = path.join(root, 'claude-a')
  const to = path.join(root, 'claude-b')
  yield* fs.makeDirectory(path.join(from, 'projects', project, 'sess-1', 'subagents'), { recursive: true })
  yield* fs.writeFileString(path.join(from, 'projects', project, 'sess-1', 'subagents', 'agent-1.jsonl'), '{"sub":1}\n')

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  return { fs, path, spawner, platform: 'linux', from, to, sessionId: 'sess-1', target: path.join(to, 'projects', project, 'sess-1.jsonl') }
})

const run = (command: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, spawner => spawner.string(ChildProcess.make(command, [...args], { stdin: 'ignore' })))

/** The bytes a file alone owns on APFS (`ATTR_CMNEXT_PRIVATESIZE`), which `stat` cannot tell. */
const privateBytes = (file: string) =>
  Effect.map(
    run('python3', [
      '-I',
      '-c',
      `import ctypes, os, sys
attrs = (ctypes.c_uint32 * 6)(5, 0, 0, 0, 0, 8)
data = (ctypes.c_uint32 * 3)()
assert ctypes.CDLL(None).getattrlist(os.fsencode(sys.argv[1]), attrs, data, 12, 33) == 0 and data[0] == 12
print(data[1] + (data[2] << 32))`,
      file,
    ]),
    Number,
  )

describe('carrying a Claude Code session to another profile', () => {
  it.effect('reconstructs an older divergent transcript in scratch space while sharing the common blocks on APFS', () =>
    Effect.gen(function* () {
      const setup = yield* profiles
      const { fs, path } = setup
      const newest = path.join(setup.from, 'projects', project, 'sess-1.jsonl')
      const older = setup.target
      const staged = `${older}.staged`
      const prefix = '{"turn":1}\n'.repeat(100_000)
      const latest = `${prefix}{"text":"é"}\n{"turn":3}\n`
      yield* fs.makeDirectory(path.dirname(older), { recursive: true })
      yield* fs.writeFileString(newest, latest)
      yield* fs.writeFileString(older, `${prefix}{"text":"è"}\n`)
      yield* fs.chmod(older, 0o600)
      yield* fs.utimes(older, new Date(1700000000000), new Date(1700000010000))
      const metadata = yield* fs.stat(older)
      const original = yield* fs.readFile(older)
      const source = yield* fs.readFile(newest)
      // The first differing byte is inside a character. A string offset would lose part of the old record.
      const shared = original.findIndex((byte, index) => byte !== source[index])
      assert.isAbove(shared, 1_000_000)
      yield* ClonedCopy.file({ ...setup, platform: 'darwin' }, newest, staged)
      yield* fs.truncate(staged, shared)
      yield* fs.writeFile(staged, original.subarray(shared), { flag: 'a' })
      yield* fs.chmod(staged, metadata.mode & 0o777)
      yield* fs.utimes(staged, Option.getOrThrow(metadata.atime), Option.getOrThrow(metadata.mtime))
      const restored = yield* fs.stat(staged)
      assert.strictEqual(restored.mode, metadata.mode)
      assert.deepStrictEqual(restored.atime, metadata.atime)
      assert.deepStrictEqual(restored.mtime, metadata.mtime)
      assert.deepStrictEqual(yield* fs.readFile(staged), original)
      assert.deepStrictEqual(yield* fs.readFile(older), original)
      assert.isTrue((yield* fs.readFileString(newest)) === latest)
      if ((yield* run('uname', ['-s'])).trim() === 'Darwin')
        assert.isBelow(yield* privateBytes(staged), yield* privateBytes(older))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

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

  // A session of 210 MB was read and written whole at every change of account: 270 MB in one minute on the owner's Mac.
  // `darwin` asks the system's `cp` for a clone, and falls back to a plain copy on a machine whose `cp` has none.
  it.effect.each(['darwin', 'linux'])('copies a long session without passing its text through this process (%s)', platform =>
    Effect.gen(function* () {
      const setup = yield* profiles
      const source = setup.path.join(setup.from, 'projects', project, 'sess-1.jsonl')
      const records = `{"a":"${'x'.repeat(1_500_000)}"}\n{"b":"${'y'.repeat(1_500_000)}"}\n`
      yield* setup.fs.writeFileString(source, `${records}{"half":"${'z'.repeat(1_500_000)}`)
      yield* setup.fs.chmod(source, 0o600)
      const whole = () => Effect.die(new Error('the whole session went through this process'))
      const fs = { ...setup.fs, readFile: whole, readFileString: whole, writeFile: whole, writeFileString: whole }
      const carry = SessionCarry.claude({ ...setup, fs, platform })
      assert.isTrue((yield* carry).carried)
      assert.isTrue((yield* setup.fs.readFileString(setup.target)) === records, 'every complete record, and not the half one')
      assert.strictEqual((yield* setup.fs.stat(setup.target)).mode & 0o777, 0o600)
      yield* setup.fs.writeFileString(setup.target, `${records}{"newer":2}\n`)
      assert.include((yield* carry).detail, 'already holds the session')
      yield* setup.fs.writeFileString(setup.target, `${records.replace('y', 'n')}{"newer":2}\n`)
      assert.include((yield* carry).detail, 'copied')
      assert.isTrue((yield* setup.fs.readFileString(setup.target)) === records, 'a copy that diverged late is replaced')
      assert.deepStrictEqual((yield* setup.fs.readDirectory(setup.path.dirname(setup.target))).toSorted(), ['sess-1', 'sess-1.jsonl'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // Only a Mac can say which blocks a file shares; elsewhere the same carry proves the plain copy.
  it.effect.each(['darwin', 'linux'])('merges the side folder and plan files into the ones already there, as clones on a Mac (%s)', platform =>
    Effect.gen(function* () {
      const setup = yield* profiles
      const { fs, path } = setup
      const text = 'x'.repeat(500_000)
      const from = path.join(setup.from, 'projects', project, 'sess-1')
      const to = path.join(path.dirname(setup.target), 'sess-1')
      const plan = path.join('todos', 'sess-1-agent-sess-1.json')
      yield* fs.writeFileString(`${from}.jsonl`, '{"a":1}\n')
      yield* fs.writeFileString(path.join(from, 'result.txt'), text)
      yield* fs.makeDirectory(path.join(setup.from, 'todos'))
      yield* fs.writeFileString(path.join(setup.from, plan), text)
      yield* fs.makeDirectory(path.join(setup.to, 'todos'), { recursive: true })
      yield* fs.writeFileString(path.join(setup.to, plan), 'older')
      yield* fs.makeDirectory(to, { recursive: true })
      yield* fs.writeFileString(path.join(to, 'result.txt'), 'older')
      yield* fs.writeFileString(path.join(to, 'own.txt'), 'only here')
      assert.notInclude((yield* SessionCarry.claude({ ...setup, platform })).detail, 'were not')
      const copies = [path.join(to, 'result.txt'), path.join(setup.to, plan)]
      for (const copy of copies) assert.isTrue((yield* fs.readFileString(copy)) === text, copy)
      assert.deepStrictEqual((yield* fs.readDirectory(to)).toSorted(), ['own.txt', 'result.txt', 'subagents'], 'merged, not nested')
      assert.strictEqual(yield* fs.readFileString(path.join(to, 'own.txt')), 'only here')
      if (platform === 'darwin' && (yield* run('uname', ['-s'])).trim() === 'Darwin')
        for (const copy of copies) assert.strictEqual(yield* privateBytes(copy), 0, `${copy} shares its blocks`)
      yield* fs.writeFileString(path.join(to, 'result.txt'), 'changed')
      assert.isTrue((yield* fs.readFileString(path.join(from, 'result.txt'))) === text, 'a change in the new profile never reaches the source')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
