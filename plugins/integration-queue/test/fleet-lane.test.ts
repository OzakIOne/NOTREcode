import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Array, Effect, FileSystem, Option, Path, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { LaneGate, makeLandingLane } from '../src/landing-lane.ts'
import { makeLandingLedger } from '../src/landing-ledger.ts'
import { makeLandingPush } from '../src/landing-push.ts'
import { makeLandingVerdicts } from '../src/landing-verdicts.ts'

/**
 * One batch on one lane (integration-queue-step2 S6b) against a scratch origin and a lander that runs here: its gate is
 * a scripted stand-in for land-git.sh. Every remote script the lane would send is recorded, never run, so nothing here
 * can end a real gate on this machine.
 */
const consumer = '4242'
const limits = { selected: 900, full: 1200, batchFull: 1200, pollSeconds: 30, graceSeconds: 60, tickMillis: 20 }

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-lane-' })
  const env = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const git = (cwd: string, args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, stdin: 'ignore', env, extendEnv: true }))
      const out = yield* Stream.mkString(Stream.decodeText(handle.stdout))
      yield* handle.exitCode

      return out.trim()
    }).pipe(Effect.scoped)
  const origin = path.join(root, 'origin.git')
  const lander = path.join(root, 'lander')
  const queue = path.join(root, 'q')
  const gates = path.join(root, 'gates')
  yield* fs.makeDirectory(path.join(queue, 'consumer.lock'), { recursive: true })
  yield* fs.makeDirectory(path.join(queue, 'probe'), { recursive: true })
  yield* fs.makeDirectory(gates, { recursive: true })
  yield* fs.writeFileString(path.join(queue, 'consumer.lock', 'owner'), `${consumer} host 0 run\n`)
  yield* fs.writeFileString(path.join(queue, 'probe', 'host-a'), '0|ok\n')
  yield* fs.writeFileString(
    path.join(queue, 'probe', 'host-a.env'),
    `LANDER_CLONE=${lander}\nLANDER_GATES=${gates}\nLANDER_GATES_FILE=${path.join(root, 'gates.jsonl')}\n`,
  )
  yield* git(root, ['init', '-q', '--bare', origin])
  yield* git(root, ['init', '-q', '-b', 'main', lander])
  yield* fs.writeFileString(path.join(lander, 'a.txt'), 'a\n')
  yield* git(lander, ['add', '-A'])
  yield* git(lander, ['commit', '-qm', 'base'])
  yield* git(lander, ['remote', 'add', 'origin', origin])
  yield* git(lander, ['push', '-q', 'origin', 'main'])
  // The stand-in gate: what it prints is chosen by <root>/scenario.
  const script = path.join(root, 'land-git.sh')
  yield* fs.writeFileString(
    script,
    [
      '#!/usr/bin/env bash',
      `export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t; cd '${lander}'`,
      `case $(cat '${root}/scenario') in`,
      '  green|mismatch) git checkout -qB _lander main && date +%s%N >"f-$1" && git add -A && git commit -qm "$1" && sha=$(git rev-parse HEAD)',
      '    tok=$LANDQ_TOKEN; [ "$(cat ' + `'${root}/scenario'` + ')" = mismatch ] && tok=foreign',
      '    echo "LANDED $tok $sha"; echo \'GATE_RECORD {"v":1,"verdict":"READY"}\'; echo "VERDICT agent-imp-$1 READY (git batch of 1) $sha gate 1m" ;;',
      '  refused) echo \'GATE_RECORD {"v":1,"verdict":"NOT_PUSHED"}\'; echo "VERDICT agent-imp-$1 NOT_PUSHED agent-imp-$1 gate=tests first=reds" ;;',
      '  silent) exit 255 ;;',
      '  slow) exec sleep 30 ;;',
      'esac',
      '',
    ].join('\n'),
  )
  const sent: Array<string> = []
  const ledger = yield* makeLandingLedger({ directory: queue })
  const lane = (overrides: Partial<typeof limits> = {}) =>
    Effect.gen(function* () {
      const pusher = yield* makeLandingPush({
        directory: queue,
        repo: path.join(queue, 'git'),
        origin: Option.some(origin),
        lane: 1,
        consumerPid: consumer,
        alive: () => Effect.succeed(true),
        pushWaitSeconds: 1,
        fetchBackoffSeconds: 0,
      })

      return yield* makeLandingLane({
        directory: queue,
        ledger,
        pusher,
        verdicts: makeLandingVerdicts({ ledger, guard: Option.none(), main: '' }),
        lane: 1,
        host: { name: 'host-a', config: '/l/lander.conf', command: `bash ${script}`, ssh: 'host-a', local: true },
        limits: { ...limits, ...overrides },
        run: remote =>
          Effect.sync(() => {
            sent.push(remote)
            return false
          }),
        remote: clone => clone,
        appendRemote: () => Effect.void,
        logFile: path.join(root, 'land-queue.log'),
        deleteLanded: Option.none(),
      })
    })
  const scenario = (name: string) => fs.writeFileString(path.join(root, 'scenario'), name)
  const events = (seq: number) => Effect.map(ledger.rows, rows => Array.filter(rows, row => row.seq === seq).map(row => `${row.state} ${row.detail}`))

  return { fs, path, root, queue, git, origin, lane, scenario, events, sent }
})

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('fleet lane', () => {
  it('builds the gate command as the shell does, and turns pushed records READY to PUSHED', () => {
    const host = { name: 'h', config: '/c', command: 'bash /b/land-git.sh', ssh: 'h', local: false }
    const command = LaneGate.command({ token: 't1', host, mode: 'full', branches: ['l-a', 'l-b'] })
    assert.isTrue(command.startsWith('LANDQ_TOKEN=t1 LANDER_CONFIG=/c LAND_SHARD_ABOVE=0 $(command -v systemd-inhibit'))
    assert.isTrue(command.includes('--why=landq-gate:l-a,l-b --mode=block)'))
    assert.isTrue(command.endsWith(' bash /b/land-git.sh l-a l-b '))
    assert.deepStrictEqual(LaneGate.records('x\nGATE_RECORD {"verdict":"READY"}\ny', true), ['{"verdict":"PUSHED"}'])
  })

  it.live('pushes a verified commit fast-forward, records it pushed, appends its gate record and leaves the trailer', () =>
    live(
      Effect.gen(function* () {
        const { fs, path, root, queue, git, origin, lane, scenario, events } = yield* fixture
        yield* scenario('green')
        const trailer = yield* (yield* lane()).land('selected', [{ seq: 1, branch: 'l-a' }])
        const pushed = yield* git(origin, ['rev-parse', 'main'])
        const rows = yield* events(1)
        assert.lengthOf(rows, 1)
        assert.strictEqual(rows[0], `pushed (git batch of 1) ${pushed} gate 1m`)
        assert.strictEqual((yield* fs.readFileString(path.join(root, 'gates.jsonl'))).trim(), '{"v":1,"verdict":"PUSHED"}')
        assert.isTrue(Option.isSome(trailer) && (yield* fs.readFileString(trailer.value)).includes(' PUSHED '))
        assert.isFalse(yield* fs.exists(path.join(queue, 'push.lane1.lock')))
      }),
    ),
  )

  it.live('a lander that answers nothing is a host failure: probe forgotten, host down, batch requeued', () =>
    live(
      Effect.gen(function* () {
        const { fs, path, queue, lane, scenario, events } = yield* fixture
        yield* scenario('silent')
        const trailer = yield* (yield* lane()).land('selected', [{ seq: 2, branch: 'l-b' }])
        assert.isTrue(Option.isNone(trailer))
        assert.deepStrictEqual(yield* events(2), ['host-failed lander host-a answered nothing (ssh 255)', 'queued requeued after a host failure'])
        assert.isFalse(yield* fs.exists(path.join(queue, 'probe', 'host-a')))
        assert.isTrue((yield* fs.readFileString(path.join(queue, 'down', 'host-a'))).endsWith(' ssh 255\n'))
      }),
    ),
  )

  it.live('records a refusal with no push and keeps its honest gate record', () =>
    live(
      Effect.gen(function* () {
        const { fs, path, root, lane, scenario, events } = yield* fixture
        yield* scenario('refused')
        yield* (yield* lane()).land('selected', [{ seq: 3, branch: 'l-c' }])
        assert.deepStrictEqual(yield* events(3), ['refused NOT_PUSHED agent-imp-l-c gate=tests first=reds'])
        assert.strictEqual((yield* fs.readFileString(path.join(root, 'gates.jsonl'))).trim(), '{"v":1,"verdict":"NOT_PUSHED"}')
      }),
    ),
  )

  it.live('past its budget the gate is told to land what it has, then ended after the grace, and the line requeues alone', () =>
    live(
      Effect.gen(function* () {
        const { lane, scenario, events, sent } = yield* fixture
        yield* scenario('slow')
        yield* (yield* lane({ selected: 1, pollSeconds: 0, graceSeconds: 0 })).land('selected', [{ seq: 4, branch: 'l-d' }])
        assert.deepStrictEqual(yield* events(4), [
          'host-failed gate over its 1 s budget (selected), after landing what it had',
          'queued requeued alone after a timeout',
        ])
        assert.isTrue(sent.some(remote => remote.endsWith("/landq.deadline'")))
        assert.isTrue(sent.some(remote => remote.includes('/tmp/land-git.lock/pid')))
      }),
    ),
  )

  it.live('a foreign token is never pushed: requeued once, refused the second time', () =>
    live(
      Effect.gen(function* () {
        const { git, origin, lane, scenario, events } = yield* fixture
        const before = yield* git(origin, ['rev-parse', 'main'])
        yield* scenario('mismatch')
        yield* (yield* lane()).land('selected', [{ seq: 5, branch: 'l-e' }])
        yield* (yield* lane()).land('selected', [{ seq: 5, branch: 'l-e' }])
        assert.deepStrictEqual(yield* events(5), [
          'queued verified commit not pushed: token-mismatch; re-gating',
          'refused verified commit not pushed twice (token-mismatch)',
        ])
        assert.strictEqual(yield* git(origin, ['rev-parse', 'main']), before)
      }),
    ),
  )
})
