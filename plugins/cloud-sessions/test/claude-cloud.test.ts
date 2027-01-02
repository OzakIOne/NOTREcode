import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { AccountView } from '@notrecode/ai-accounts/contracts'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Deferred, Effect, Fiber, FileSystem, Layer, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { type ClaudeCli, runClaude } from '../src/claude-send.ts'
import { parseClaudeSession } from '../src/claude-id.ts'
import type { CloudSession, CloudSessionState } from '../src/contracts.ts'
import { makeCloudRecords, migrations, type CloudSessionStart } from '../src/records.ts'
import { nextStep } from '../src/next-step.ts'
import { type CloudSessionEvent, cloudStep } from '../src/session-machine.ts'

const remote = 'session_01TestClaudeAbc'

const account = (id: string, enabled = true, state: 'authenticated' | 'unauthenticated' = 'authenticated') =>
  ({
    account: {
      id,
      kind: 'claude',
      displayName: id,
      host: 'local',
      profileDir: null,
      secret: null,
      provider: null,
      priority: 0,
      labels: [],
      allowExtraUsage: false,
      enabled,
      createdAt: 0,
    },
    auth: { account: id, state, method: null, detail: '', checkedAt: 0 },
    quota: null,
    readDueAt: null,
  }) satisfies AccountView

const session = (change: Partial<CloudSession> = {}): CloudSession => ({
  id: 'cloud-1',
  provider: 'claude',
  account: 'claude-1',
  remote,
  message: null,
  url: `https://claude.ai/code/${remote}`,
  environment: null,
  origin: null,
  branch: null,
  commit: null,
  thread: null,
  run: null,
  state: 'unfollowed',
  detail: null,
  answer: null,
  usage: null,
  turn: 0,
  createdAt: 0,
  updatedAt: 0,
  ...change,
})

describe('the id of a Claude Code cloud session', () => {
  it('takes a bare id, with its two prefixes, and a claude.ai/code link with or without scheme or query', () => {
    assert.strictEqual(parseClaudeSession('session_01AbCd-_9'), 'session_01AbCd-_9')
    assert.strictEqual(parseClaudeSession('cse_0123456789abcdef'), 'cse_0123456789abcdef')
    assert.strictEqual(parseClaudeSession('  session_01AbCd  '), 'session_01AbCd')
    assert.strictEqual(parseClaudeSession('https://claude.ai/code/session_01AbCd'), 'session_01AbCd')
    assert.strictEqual(parseClaudeSession('http://claude.ai/code/cse_0123'), 'cse_0123')
    assert.strictEqual(parseClaudeSession('claude.ai/code/session_01AbCd'), 'session_01AbCd')
    assert.strictEqual(parseClaudeSession('https://claude.ai/code/session_01AbCd?utm_source=x'), 'session_01AbCd')
    assert.strictEqual(parseClaudeSession('https://claude.ai/code/session_01AbCd#top'), 'session_01AbCd')
  })

  it('refuses another host, another path, a sign-in in the link, flag-like text and anything with a space or a shell character', () => {
    const refused = [
      '',
      'session_',
      'cse_',
      'sessionabc',
      'session_abc def',
      '--session_abc',
      '-p',
      'session_abc;rm -rf',
      'session_abc$(id)',
      'https://example.com/code/session_abc',
      'https://claude.ai.example.com/code/session_abc',
      'https://claude.ai/chat/session_abc',
      'https://claude.ai/code/session_abc/extra',
      'https://claude.ai/code/--session_abc',
      'https://user:pass@claude.ai/code/session_abc',
      'ftp://claude.ai/code/session_abc',
      'https://claude.ai/code/',
    ]
    for (const text of refused) assert.isNull(parseClaudeSession(text), `accepted ${JSON.stringify(text)}`)
  })
})

describe('the state machine of a Claude Code cloud session', () => {
  const step = (state: CloudSessionState, event: CloudSessionEvent) => cloudStep(state, event, 'claude')

  it('a message goes out from unfollowed, queued, failed and not-sent, and only from them', () => {
    for (const state of ['unfollowed', 'queued', 'failed', 'not-sent'] as const) assert.strictEqual(step(state, 'send'), 'sending', state)
    for (const state of ['sending', 'unsure'] as const) assert.isNull(step(state, 'send'), state)
  })

  it('sending settles as queued, not-sent, failed or unsure, and never as finished', () => {
    assert.strictEqual(step('sending', 'queued'), 'queued')
    assert.strictEqual(step('sending', 'notSent'), 'not-sent')
    assert.strictEqual(step('sending', 'failed'), 'failed')
    assert.strictEqual(step('sending', 'lost'), 'unsure')
    assert.isNull(step('sending', 'completed'))
  })

  it('unsure is settled by what a person saw or by the queue answer, and nothing sends it again', () => {
    assert.strictEqual(step('unsure', 'sawRunning'), 'unfollowed')
    assert.strictEqual(step('unsure', 'sawEnded'), 'queued')
    assert.strictEqual(step('unsure', 'sawNothing'), 'not-sent')
    assert.strictEqual(step('unsure', 'queued'), 'queued')
    assert.isNull(step('unsure', 'send'))
  })

  it('a lost lease changes nothing for a session that was queued or never sent', () => {
    assert.isNull(step('unfollowed', 'lost'))
    assert.isNull(step('queued', 'lost'))
    assert.strictEqual(step('sending', 'lost'), 'unsure')
  })

  it('Claude has no stop, and Codex keeps its own machine', () => {
    assert.isNull(step('queued', 'stopAsked'))
    assert.isNull(step('unfollowed', 'stopAsked'))
    assert.isNull(cloudStep('sending', 'queued', 'codex'))
    assert.strictEqual(cloudStep('sending', 'completed', 'codex'), 'finished')
  })
})

describe('the next step of a Claude Code cloud session', () => {
  it('a queued session may take another message, and says how to bring it back here', () => {
    const view = nextStep(session({ state: 'queued', turn: 1 }), [account('claude-1')])
    assert.isTrue(view.canSend)
    assert.include(view.next, `notre cloud send cloud-1 "<message>"`)
    assert.include(
      view.next,
      `Bring it here: in a clean checkout of the same repository, signed in as claude-1, run \`claude --teleport ${remote}\` once the session pushed its branch.`,
    )
  })

  it('the teleport line names the origin repository of the folder the session was added with', () => {
    const view = nextStep(session({ origin: { host: 'github.com', repository: 'example/sample' }, state: 'unfollowed' }), [account('claude-1')])
    assert.isTrue(view.canSend)
    assert.include(view.next, 'in a clean checkout of github.com/example/sample, signed in as claude-1')
  })

  it('unfollowed, failed and not-sent may take a message too', () => {
    for (const state of ['unfollowed', 'failed', 'not-sent'] as const) assert.isTrue(nextStep(session({ state }), [account('claude-1')]).canSend, state)
  })

  it('an archived session takes no message, and the next step says to start a new one', () => {
    const view = nextStep(session({ state: 'not-sent', detail: 'cloud session cse_x is archived and cannot accept new messages' }), [account('claude-1')])
    assert.isFalse(view.canSend)
    assert.strictEqual(view.next, 'archived: start a new session on claude.ai/code and add it')
  })

  it('an unsure session asks for a check first, with its link, and never offers a send', () => {
    const view = nextStep(session({ state: 'unsure', turn: 1 }), [account('claude-1')])
    assert.isFalse(view.canSend)
    assert.include(view.next, 'Check first, the message may have arrived')
    assert.include(view.next, `open https://claude.ai/code/${remote}`)
    assert.include(view.next, 'notre cloud check cloud-1 --found')
    assert.notInclude(view.next, 'claude --teleport')
  })

  it('a signed-out or missing account stops the next message and names the account', () => {
    const signedOut = nextStep(session({ state: 'queued' }), [account('claude-1', true, 'unauthenticated')])
    assert.isFalse(signedOut.canSend)
    assert.include(signedOut.next, 'claude-1 is signed out')
    const missing = nextStep(session({ state: 'queued' }), [account('claude-2')])
    assert.isFalse(missing.canSend)
    assert.include(missing.next, 'claude-1 is not on this installation')
  })
})

const start: CloudSessionStart = {
  id: 'cloud-1',
  provider: 'claude',
  account: 'claude-1',
  environment: null,
  origin: null,
  branch: null,
  commit: null,
  thread: null,
  run: null,
}

const recordsHere = Effect.gen(function* () {
  yield* migrate({ plugin: 'cloud-sessions', migrations })

  return makeCloudRecords(yield* SqlClient.SqlClient)
})

/** Waits until the send has registered its timeout, so the next `adjust` cannot run before it exists. */
const untilTimeoutRegistered: Effect.Effect<void> = TestClock.testClockWith(clock =>
  clock.stateUnsafe().sleeps.length > 0 ? Effect.void : Effect.yieldNow.pipe(Effect.andThen(untilTimeoutRegistered)),
)

/**
 * The real spawner, and a record of the process it started: the test waits on that signal instead of polling for the
 * process, and it can ask the process itself whether it ended.
 */
const recordingSpawner = (started: Deferred.Deferred<ChildProcessSpawner.ChildProcessHandle>) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner

      return ChildProcessSpawner.make(command => real.spawn(command).pipe(Effect.tap(handle => Deferred.succeed(started, handle))))
    }),
  )

describe('a Claude Code send that never answers', () => {
  it.effect('is ended after its minute, and its session is recorded unsure: nothing says the message was queued', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const binary = path.join(dir, 'claude')
      // A `claude` that never answers: it becomes a sleep that would outlive the test if nothing ended it.
      yield* fs.writeFileString(binary, '#!/bin/sh\nexec sleep 3600\n')
      yield* fs.chmod(binary, 0o755)
      const cli: ClaudeCli = { binary, args: [], environment: {} }
      const records = yield* recordsHere
      yield* records.begin(start)
      const started = yield* Deferred.make<ChildProcessSpawner.ChildProcessHandle>()

      const send = yield* Effect.forkChild(
        runClaude(records, { id: start.id, turn: 1 }, cli, remote, 'Fix the test').pipe(Effect.provide(recordingSpawner(started))),
      )
      const child = yield* Deferred.await(started)
      yield* untilTimeoutRegistered
      // Just before the minute the send is still waiting, and the record says so.
      yield* TestClock.adjust('59 seconds')
      assert.include((yield* records.list(10))[0], { state: 'sending', turn: 1 })
      // At the minute the timeout fires: the process is killed and the session is recorded as lost.
      yield* TestClock.adjust('1 second')
      yield* Fiber.join(send)

      // A process ended by a signal reports as an error from `exitCode`: waiting for that is waiting for its end.
      yield* Effect.ignore(child.exitCode)
      assert.isFalse(yield* child.isRunning)
      const [session] = yield* records.list(10)
      assert.include(session, { id: start.id, state: 'unsure', turn: 1, remote: null, url: null })
      assert.include(session?.detail ?? '', 'did not answer within a minute')
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' })), Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
