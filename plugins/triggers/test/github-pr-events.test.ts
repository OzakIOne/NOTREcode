import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { threadsCreate } from '@notrecode/threads/contracts'
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Option,
  Path,
  Queue,
  Ref,
  References,
  Schedule,
  Schema,
  Sink,
  type Scope,
  Stream,
} from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { TestClock } from 'effect/testing'
import { type Fire, type SourceEvent, triggersPlugin, triggersSource, wakeMe } from '../src/index.ts'
import { as, boot, type Recorded, scratch, supervise } from './harness.ts'
import { makePullRequestListeners } from '../src/sources/pull-request-listeners.ts'

const database = temporaryDatabase('notrecode.sqlite')

const fakeGhScript = [
  '#!/bin/sh',
  'dir=${0%/*}',
  'case "$1 $2" in',
  '  "pr view")',
  // One appended line per look: two looks at once would lose a count that is read, raised and written back.
  '    printf \'view\\n\' >> "$dir/views"',
  '    count=$(($(wc -l < "$dir/views")))',
  '    if [ -f "$dir/unique" ]; then',
  '      body=$(printf \'{"state":"OPEN","url":"https://github.com/acme/app/pull/12","title":"Unique","mergedAt":null,"reviewDecision":null,"headRefOid":"h%s","comments":[],"statusCheckRollup":[]}\' "$count")',
  '    else',
  '      body=$(cat "$dir/view.json")',
  '    fi',
  '    if [ -f "$dir/gate-view" ]; then',
  '      [ -p "$dir/gate-fifo" ] || mkfifo "$dir/gate-fifo"',
  '      printf \'%s\\n\' "$count" > "$dir/view-waiting"',
  '      read _ < "$dir/gate-fifo"',
  '    fi',
  '    printf \'%s\\n\' "$body"',
  '    printf \'%s\\n\' "$count" >> "$dir/view-done.log"',
  '    ;;',
  '  "event listen")',
  '    printf \'%s\\n\' "$*" >> "$dir/listener-calls.log"',
  '    printf \'%s\\n\' "$$" >> "$dir/listeners.log"',
  '    if [ -f "$dir/refuse-comment" ]; then',
  '      case "$*" in',
  '        *comment.created*)',
  "          printf 'unknown event type: comment.created\\n' >&2",
  '          exit 1',
  '          ;;',
  '      esac',
  '    fi',
  '    if [ -f "$dir/event-fail" ]; then',
  '      printf \'unknown command "event" for "gh"\\n\' >&2',
  '      exit 1',
  '    fi',
  '    [ -p "$dir/stream-fifo" ] || mkfifo "$dir/stream-fifo"',
  '    printf \'ready\\n\' > "$dir/listener-ready"',
  "    trap 'exit 0' TERM INT",
  '    while true; do',
  '      while IFS= read -r line; do',
  '        case "$line" in',
  '          listen)',
  "            printf 'Listening for events.\\n' >&2",
  '            printf \'listening\\n\' >> "$dir/listener-log"',
  '            ;;',
  '          event:*)',
  '            printf \'%s\\n\' "${line#event:}"',
  '            ;;',
  '          break)',
  '            printf \'ended\\n\' >> "$dir/listener-log"',
  '            exit 7',
  '            ;;',
  '        esac',
  '        printf \'%s\\n\' "$line" >> "$dir/processed.log"',
  '      done < "$dir/stream-fifo"',
  '    done',
  '    ;;',
  '  *)',
  '    printf \'unknown gh call: %s\\n\' "$*" >&2',
  '    exit 1',
  '    ;;',
  'esac',
  '',
].join('\n')

const view = (head: string, state = 'OPEN', url = `https://github.com/acme/app/pull/12`) => ({
  state,
  url,
  title: 'Speed up the parser',
  mergedAt: state === 'MERGED' ? '2026-11-30T00:00:00Z' : null,
  reviewDecision: null,
  headRefOid: head,
  comments: [],
  statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }],
})

const ghConfig = (gh: string, every = '1 hour') => ({ repo: 'acme/app', number: 12, every, gh })

interface Fixture {
  readonly dir: string
  readonly gh: string
  readonly setView: (snapshot: ReturnType<typeof view>) => Effect.Effect<void>
  readonly write: (name: string, text: string) => Effect.Effect<void>
  readonly read: (name: string) => Effect.Effect<string>
  readonly waitFor: (name: string, predicate?: (text: string) => boolean) => Effect.Effect<string>
  readonly views: Effect.Effect<number>
  readonly waitViews: (count: number) => Effect.Effect<string>
  readonly lines: (name: string) => Effect.Effect<ReadonlyArray<string>>
  readonly waitLines: (name: string, count: number) => Effect.Effect<string>
  readonly send: (line: string) => Effect.Effect<void>
  readonly release: (line?: string) => Effect.Effect<void>
  readonly remove: (name: string) => Effect.Effect<void>
}

const fakeGh = (): Effect.Effect<Fixture, never, Scope.Scope | FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-gh-events-' }).pipe(Effect.orDie)
    const gh = path.join(dir, 'gh')
    yield* fs.writeFileString(gh, fakeGhScript).pipe(Effect.orDie)
    yield* fs.chmod(gh, 0o755).pipe(Effect.orDie)
    const file = (name: string) => path.join(dir, name)
    const read = (name: string) => fs.readFileString(file(name)).pipe(Effect.orElseSucceed(() => ''))
    const write = (name: string, text: string) => fs.writeFileString(file(name), text).pipe(Effect.orDie)
    const lines = (name: string) =>
      Effect.map(read(name), text =>
        text
          .split('\n')
          .map(line => line.trim())
          .filter(line => line !== ''),
      )
    const waitFor = (name: string, predicate: (text: string) => boolean = text => text.length > 0) =>
      read(name).pipe(Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: predicate }), Effect.orDie)
    const waitLines = (name: string, count: number) => waitFor(name, text => text.split('\n').filter(line => line.trim() !== '').length >= count)
    const views = Effect.map(lines('views'), looks => looks.length)

    return {
      dir,
      gh,
      setView: snapshot => write('view.json', JSON.stringify(snapshot)),
      write,
      read,
      waitFor,
      views,
      waitViews: count => waitLines('views', count),
      lines,
      waitLines,
      send: line => write('stream-fifo', `${line}\n`),
      release: (line = '') => write('gate-fifo', `${line}\n`),
      remove: name => fs.remove(file(name), { force: true }).pipe(Effect.orDie),
    } satisfies Fixture
  })

const startSource = (kernel: KernelShape, triggerId: string, config: typeof Schema.Json.Type) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<SourceEvent>()
    const fiber = yield* Effect.forkScoped(
      kernel.stream(triggersSource, { triggerId, type: 'github.pr', config, cursor: null, createdAt: 0 }).pipe(
        Stream.filter(event => event.checkpoint !== true),
        Stream.runForEach(event => Queue.offer(events, event)),
        Effect.orDie,
      ),
    )

    return {
      events,
      next: (predicate: (event: SourceEvent) => boolean = () => true) => Queue.take(events).pipe(Effect.repeat({ until: predicate })),
      stop: Fiber.interrupt(fiber),
    }
  })

const keyOf = (event: SourceEvent) => event.key ?? ''

const alive = (pid: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* spawner.exitCode(ChildProcess.make('/bin/sh', ['-c', `kill -0 ${pid}`], { stdin: 'ignore' })).pipe(
      Effect.map(code => Number(code) === 0),
      Effect.orElseSucceed(() => false),
    )
  })

const waitUntil = <A, E, R>(read: Effect.Effect<A, E, R>, until: (value: A) => boolean) =>
  read.pipe(Effect.repeat({ schedule: Schedule.spaced('10 millis'), until }))

const withKernel = <A, E>(
  options: {
    readonly pullRequestEvents?: 'auto' | 'off'
    readonly pullRequestEventSettle?: Duration.Input
    readonly pullRequestListenerRetryDelay?: Duration.Input
  },
  body: (ctx: Fixture & { readonly kernel: KernelShape }) => Effect.Effect<A, E, ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fixture = yield* fakeGh()
    const kernel = yield* makeKernel([
      triggersPlugin({
        reconcileInterval: '1 day',
        restartDelay: '1 day',
        pullRequestEventSettle: '20 millis',
        pullRequestListenerRetryDelay: '1 hour',
        ...options,
      }),
    ]).pipe(Effect.orDie)

    return yield* body({ ...fixture, kernel })
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database)))

const fast = { pullRequestEvents: 'auto', pullRequestEventSettle: '20 millis', pullRequestListenerRetryDelay: '1 hour' } as const

const commentEvent = 'com.github.pull_request.comment.created.v1'

interface LogLine {
  readonly level: string
  readonly text: string
}

/** Runs `effect` with a logger that keeps each line, debug included, so a test can count what a listener logged. */
const collectingLogs = <A, E, R>(effect: Effect.Effect<A, E, R>, into: Array<LogLine>) => {
  const collector = Logger.make<unknown, void>(options => {
    const message = Array.isArray(options.message) ? options.message : [options.message]
    into.push({ level: String(options.logLevel), text: message.map(part => String(part)).join(' ') })
  })

  return Effect.provide(effect, Logger.layer([collector], { mergeWithExisting: false })).pipe(Effect.provideService(References.MinimumLogLevel, 'Debug'))
}

interface MemoryAnswer {
  readonly stdout?: string
  readonly stderr?: string
  /** Lines the process prints after it started, on stdout and stderr: the test offers them when gh would print them. */
  readonly stdoutLive?: Queue.Queue<string>
  readonly stderrLive?: Queue.Queue<string>
  readonly code?: number
  /** What the process waits on before it exits; none means it exits at once. */
  readonly ends?: Effect.Effect<void>
}

interface MemoryCall {
  readonly args: ReadonlyArray<string>
  readonly at: number
}

/**
 * A `gh` answered from memory that records the clock time of each start. A command it does not answer fails the test:
 * no real `gh` runs and no process is started (AGENTS.md Toolchain 6's exception for programs answered in memory).
 */
const memoryGh = (answer: (call: MemoryCall) => MemoryAnswer | undefined) => {
  const calls: Array<MemoryCall> = []
  const spawner = ChildProcessSpawner.make(command => {
    if (command._tag !== 'StandardCommand') return Effect.die(new Error('a pipeline is not answered from memory'))
    const args = command.args.map(String)
    return Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis
      const call = { args, at } satisfies MemoryCall
      const reply = answer(call)
      if (reply === undefined) return yield* Effect.die(new Error(`gh ${args.join(' ')}: no answer for this command in the test`))
      calls.push(call)
      const stdout = Stream.encodeText(Stream.concat(Stream.make(reply.stdout ?? ''), reply.stdoutLive ? Stream.fromQueue(reply.stdoutLive) : Stream.empty))
      const stderr = Stream.encodeText(Stream.concat(Stream.make(reply.stderr ?? ''), reply.stderrLive ? Stream.fromQueue(reply.stderrLive) : Stream.empty))
      const exitCode = Effect.suspend(() => reply.ends ?? Effect.void).pipe(Effect.as(ChildProcessSpawner.ExitCode(reply.code ?? 0)))

      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode,
        exitStatus: Effect.map(exitCode, code => ({ _tag: 'Exited', code })),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout,
        stderr,
        all: Stream.merge(stdout, stderr),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      })
    })
  })

  return { spawner, calls }
}

const eventTypesIn = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  const index = args.indexOf('--event')
  const list = index === -1 ? undefined : args[index + 1]
  return list === undefined ? [] : list.split(',')
}

const prViewCalls = (calls: ReadonlyArray<MemoryCall>) => calls.filter(call => call.args[0] === 'pr' && call.args[1] === 'view')
const listenCalls = (calls: ReadonlyArray<MemoryCall>) => calls.filter(call => call.args[0] === 'event' && call.args[1] === 'listen')

const until = <A>(read: Effect.Effect<A>, predicate: (value: A) => boolean) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 1_000; tries++) {
      const value = yield* read
      if (predicate(value)) return value
      yield* Effect.yieldNow
    }
    return yield* Effect.die(new Error('the condition did not hold in time'))
  })

const settle = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, { discard: true })

const drainEvents = (queue: Queue.Queue<SourceEvent>) =>
  Effect.gen(function* () {
    const size = yield* Queue.size(queue)
    return yield* Effect.forEach(Array.from({ length: size }), () => Queue.take(queue))
  })

describe('github.pr event listening', () => {
  it.live('a change announced by an event fires at once, and its payload reaches no event', () =>
    withKernel(fast, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        const source = yield* startSource(ctx.kernel, 'events-a', ghConfig(ctx.gh))
        yield* ctx.waitViews(1)
        yield* ctx.waitFor('listener-ready')
        yield* ctx.send('listen')
        yield* ctx.waitFor('listener-log', text => text.includes('listening'))
        yield* ctx.waitViews(2)
        yield* ctx.waitLines('view-done.log', 2)
        yield* ctx.setView(view('b2'))
        yield* ctx.send('event:{"payload":"EVENT_PAYLOAD_MARKER"}')
        const first = yield* source.next()
        const second = yield* source.next()
        assert.deepStrictEqual(
          [keyOf(first), keyOf(second)],
          ['pr:acme/app#12:checks:b2:passing', 'pr:acme/app#12:push:b2'],
          'the event wakes the look without waiting for the hour timer',
        )
        assert.notInclude(JSON.stringify([first, second]), 'EVENT_PAYLOAD_MARKER', 'the payload is never parsed, logged or passed on')
        const calls = yield* ctx.read('listener-calls.log')
        assert.include(calls, '--resource https://github.com/acme/app/pull/12')
        assert.include(calls, 'com.github.pull_request.review.submitted.v1')
      }),
    ),
  )

  it.live('a change made between the first look and the listening line is found by the look after that line', () =>
    withKernel(fast, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        const source = yield* startSource(ctx.kernel, 'events-b', ghConfig(ctx.gh))
        yield* ctx.waitViews(1)
        yield* ctx.waitLines('view-done.log', 1)
        yield* ctx.waitFor('listener-ready')
        yield* ctx.setView(view('b2'))
        yield* ctx.send('listen')
        yield* ctx.waitFor('listener-log', text => text.includes('listening'))
        const event = yield* source.next(event => keyOf(event).endsWith(':push:b2'))
        assert.strictEqual(keyOf(event), 'pr:acme/app#12:push:b2')
      }),
    ),
  )

  it.live('two sources on one pull request share one listener, kept until the last ends', () =>
    withKernel(fast, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        const config = ghConfig(ctx.gh)
        const first = yield* startSource(ctx.kernel, 'events-c1', config)
        const second = yield* startSource(ctx.kernel, 'events-c2', config)
        yield* ctx.waitViews(2)
        yield* ctx.waitFor('listener-ready')
        yield* ctx.send('listen')
        yield* ctx.waitFor('listener-log', text => text.includes('listening'))
        const pids = yield* ctx.lines('listeners.log')
        assert.lengthOf(pids, 1, 'one gh event listen process serves both sources')
        const pid = pids[0] ?? ''
        yield* first.stop
        assert.isTrue(yield* alive(pid), 'ending one source keeps the shared listener')
        assert.lengthOf(yield* ctx.lines('listeners.log'), 1)
        yield* second.stop
        yield* waitUntil(alive(pid), value => !value)
        assert.isFalse(yield* alive(pid), 'ending the last source stops the process')
        assert.lengthOf(yield* ctx.lines('listeners.log'), 1, 'no new listener was started')
      }),
    ),
  )

  it.live('a second source joining a listening listener looks again for an event heard during its first look', () =>
    withKernel(fast, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        const config = ghConfig(ctx.gh)
        yield* startSource(ctx.kernel, 'events-join-1', config)
        yield* ctx.waitViews(1)
        yield* ctx.waitFor('listener-ready')
        yield* ctx.send('listen')
        yield* ctx.waitFor('listener-log', text => text.includes('listening'))
        yield* ctx.waitViews(2)
        yield* ctx.waitLines('view-done.log', 2)
        yield* ctx.write('gate-view', 'on')
        const second = yield* startSource(ctx.kernel, 'events-join-2', config)
        yield* ctx.waitFor('view-waiting', text => text.trim() === '3')
        yield* ctx.setView(view('b2'))
        yield* ctx.send('event:{"payload":"JOIN_MARKER"}')
        yield* ctx.waitFor('view-waiting', text => text.trim() === '4')
        yield* ctx.remove('gate-view')
        yield* ctx.release()
        const event = yield* second.next(event => keyOf(event).endsWith(':push:b2'))
        assert.strictEqual(keyOf(event), 'pr:acme/app#12:push:b2')
        assert.notInclude(JSON.stringify(event), 'JOIN_MARKER')
      }),
    ),
  )

  it.live('an old gh that refuses the event command leaves the poll working and is tried again after its delay', () =>
    withKernel({ ...fast, pullRequestListenerRetryDelay: '60 millis' }, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        yield* ctx.write('event-fail', '1')
        const source = yield* startSource(ctx.kernel, 'events-d', ghConfig(ctx.gh, '20 millis'))
        yield* ctx.waitLines('listeners.log', 2)
        yield* ctx.setView(view('b2'))
        const event = yield* source.next(event => keyOf(event).endsWith(':push:b2'))
        assert.strictEqual(keyOf(event), 'pr:acme/app#12:push:b2', 'the poll still finds the change')
        yield* ctx.waitLines('listeners.log', 4)
      }),
    ),
  )

  it.live('a refused comment event type falls back to the five documented types at once, without the retry delay', () =>
    withKernel(fast, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        yield* ctx.write('refuse-comment', '1')
        yield* startSource(ctx.kernel, 'events-six', ghConfig(ctx.gh))
        yield* ctx.waitFor('listener-ready')
        yield* ctx.send('listen')
        yield* ctx.waitFor('listener-log', text => text.includes('listening'))
        const calls = yield* ctx.lines('listener-calls.log')
        assert.lengthOf(calls, 2, 'the six-type call was refused and the five-type one took over at once')
        assert.include(calls[0] ?? '', 'comment.created')
        assert.notInclude(calls[1] ?? '', 'comment.created')
        assert.include(calls[1] ?? '', 'com.github.pull_request.state.changed.v1')
      }),
    ),
  )

  it.live('a broken stream after falling back asks for the five documented types again', () =>
    withKernel({ ...fast, pullRequestListenerRetryDelay: '60 millis' }, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        yield* ctx.write('refuse-comment', '1')
        yield* startSource(ctx.kernel, 'events-six-break', ghConfig(ctx.gh))
        yield* ctx.waitFor('listener-ready')
        yield* ctx.send('listen')
        yield* ctx.waitFor('listener-log', text => text.includes('listening'))
        yield* ctx.waitLines('listener-calls.log', 2)
        yield* ctx.send('break')
        yield* ctx.waitFor('listener-log', text => text.includes('ended'))
        yield* ctx.waitLines('listener-calls.log', 3)
        const calls = yield* ctx.lines('listener-calls.log')
        assert.notInclude(calls[2] ?? '', 'comment.created')
        assert.include(calls[2] ?? '', 'com.github.pull_request.state.changed.v1')
      }),
    ),
  )

  it.live('a stream that breaks after listening leaves the poll finding the next change', () =>
    withKernel(fast, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        const source = yield* startSource(ctx.kernel, 'events-e', ghConfig(ctx.gh, '50 millis'))
        yield* ctx.waitViews(1)
        yield* ctx.waitFor('listener-ready')
        yield* ctx.send('listen')
        yield* ctx.waitFor('listener-log', text => text.includes('listening'))
        yield* ctx.send('break')
        yield* ctx.waitFor('listener-log', text => text.includes('ended'))
        yield* ctx.setView(view('b2'))
        const event = yield* source.next(event => keyOf(event).endsWith(':push:b2'))
        assert.strictEqual(keyOf(event), 'pr:acme/app#12:push:b2')
        yield* ctx.waitLines('listener-calls.log', 2)
        assert.lengthOf(yield* ctx.lines('listeners.log'), 2, 'the stream that ended at once is replaced at once by the five-type stream')
        const calls = yield* ctx.lines('listener-calls.log')
        assert.include(calls[0] ?? '', 'comment.created')
        assert.notInclude(calls[1] ?? '', 'comment.created')
      }),
    ),
  )

  it.live('a url outside github.com never starts a listener', () =>
    withKernel(fast, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1', 'OPEN', 'https://example.com/acme/app/pull/12'))
        yield* startSource(ctx.kernel, 'events-f-url', ghConfig(ctx.gh, '20 millis'))
        yield* ctx.waitViews(2)
        assert.strictEqual(yield* ctx.read('listeners.log'), '')
      }),
    ),
  )

  it.live('a merged pull request never starts a listener', () =>
    withKernel(fast, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1', 'MERGED'))
        yield* startSource(ctx.kernel, 'events-f-merged', ghConfig(ctx.gh, '20 millis'))
        yield* ctx.waitViews(2)
        assert.strictEqual(yield* ctx.read('listeners.log'), '')
      }),
    ),
  )

  it.live('pullRequestEvents off never starts a listener', () =>
    withKernel({ ...fast, pullRequestEvents: 'off' }, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        yield* startSource(ctx.kernel, 'events-f-off', ghConfig(ctx.gh, '20 millis'))
        yield* ctx.waitViews(2)
        assert.strictEqual(yield* ctx.read('listeners.log'), '')
      }),
    ),
  )

  it.effect(
    'without pullRequestEvents, no listener starts and the pull request is looked at every minute',
    () => {
      const gh = memoryGh(({ args }) => {
        if (args[0] === 'pr' && args[1] === 'view') return { stdout: JSON.stringify(view('a1')) }
        if (args[0] === 'event' && args[1] === 'listen') return { stderr: 'Listening for events.\n', ends: Effect.never }
        return undefined
      })

      return Effect.gen(function* () {
        const kernel = yield* makeKernel([
          triggersPlugin({
            reconcileInterval: '1 day',
            restartDelay: '1 day',
            pullRequestEventSettle: '20 millis',
            pullRequestListenerRetryDelay: '1 hour',
          }),
        ]).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, gh.spawner))
        yield* startSource(kernel, 'default-look-minute', { repo: 'acme/app', number: 12, gh: 'gh' })
        yield* until(
          Effect.sync(() => prViewCalls(gh.calls).length),
          views => views >= 1,
        )
        assert.lengthOf(listenCalls(gh.calls), 0, 'no listener starts without pullRequestEvents')
        yield* TestClock.adjust('1 minute')
        assert.lengthOf(prViewCalls(gh.calls), 2, 'the next look is one minute later')
        assert.lengthOf(listenCalls(gh.calls), 0, 'no listener starts at the next look either')
        yield* TestClock.adjust('1 minute')
        assert.lengthOf(prViewCalls(gh.calls), 3, 'it keeps looking every minute')
        assert.lengthOf(listenCalls(gh.calls), 0)
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database)))
    },
    15_000,
  )

  it.live('a burst of events during a look costs one more look, not one per event', () =>
    withKernel({ ...fast, pullRequestEventSettle: '60 millis' }, ctx =>
      Effect.gen(function* () {
        yield* ctx.setView(view('a1'))
        const source = yield* startSource(ctx.kernel, 'events-g', ghConfig(ctx.gh))
        yield* ctx.waitViews(1)
        yield* ctx.waitFor('listener-ready')
        yield* ctx.send('listen')
        yield* ctx.waitFor('listener-log', text => text.includes('listening'))
        yield* ctx.waitViews(2)
        yield* ctx.waitLines('view-done.log', 2)
        yield* ctx.write('gate-view', 'on')
        yield* ctx.write('unique', 'on')
        yield* ctx.send('event:{"n":1}')
        yield* ctx.waitFor('view-waiting', text => text.trim() === '3')
        yield* ctx.send('event:{"n":2}')
        yield* ctx.waitLines('processed.log', 3)
        yield* ctx.send('event:{"n":3}')
        yield* ctx.waitLines('processed.log', 4)
        yield* ctx.send('event:{"n":4}')
        yield* ctx.waitLines('processed.log', 5)
        yield* ctx.release()
        yield* source.next(event => keyOf(event).endsWith(':push:h3'))
        yield* ctx.waitFor('view-waiting', text => text.trim() === '4')
        yield* ctx.release()
        yield* source.next(event => keyOf(event).endsWith(':push:h4'))
        const fifth = yield* ctx.waitViews(5).pipe(Effect.timeoutOption('300 millis'))
        assert.isTrue(Option.isNone(fifth), 'the burst caused one look (h4), not one look per event')
        assert.strictEqual(yield* ctx.views, 4)
      }),
    ),
  )

  it.effect('a stream that listens and ends at once asks six, then five at once, then waits longer each time up to an hour', () => {
    const logs: Array<LogLine> = []
    return collectingLogs(
      Effect.gen(function* () {
        const gh = memoryGh(({ args }) => (args[0] === 'event' && args[1] === 'listen' ? { stderr: 'Listening for events.\n', code: 0 } : undefined))
        const listeners = yield* makePullRequestListeners({ spawner: gh.spawner, retryDelay: '1 minute' })
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* listeners.hold({ gh: 'gh', repo: 'acme/app', number: 12 })
            yield* TestClock.adjust(Duration.zero)
            const asksComment = (call: MemoryCall | undefined) => eventTypesIn(call?.args ?? []).includes(commentEvent)
            assert.lengthOf(gh.calls, 2, 'the six-type stream that ended at once was followed at once by the five-type stream')
            assert.isTrue(asksComment(gh.calls[0]), 'the first stream asks for all six event types')
            assert.isFalse(asksComment(gh.calls[1]), 'the stream that took over asks for the five documented types')
            assert.deepStrictEqual(
              gh.calls.map(call => call.at),
              [0, 0],
            )
            let minutes = 0
            let starts = 2
            for (const wait of [1, 2, 4, 8, 16, 32, 60, 60]) {
              yield* TestClock.adjust(`${wait} minutes`)
              minutes += wait
              starts += 1
              assert.lengthOf(gh.calls, starts, `after ${minutes} minutes the listener started its ${starts}th stream`)
              assert.strictEqual(gh.calls[starts - 1]?.at, minutes * 60_000)
              assert.isFalse(asksComment(gh.calls[starts - 1]), 'it keeps asking for the five documented types')
            }
            const info = logs.filter(line => line.level === 'Info')
            assert.lengthOf(info, 1, 'one info line for the listener')
            assert.include(info[0]?.text ?? '', 'ended at once')
            assert.include(info[0]?.text ?? '', 'polled')
            assert.notInclude(info[0]?.text ?? '', 'update gh')
            assert.lengthOf(
              logs.filter(line => line.level === 'Debug'),
              8,
              'the later lines are debug lines',
            )
          }),
        )
      }),
      logs,
    )
  })

  it.effect('a gh that refuses the event command asks six then five and waits longer each time up to an hour', () => {
    const logs: Array<LogLine> = []
    return collectingLogs(
      Effect.gen(function* () {
        const gh = memoryGh(({ args }) => (args[0] === 'event' && args[1] === 'listen' ? { stderr: 'unknown command "event" for "gh"\n', code: 1 } : undefined))
        const listeners = yield* makePullRequestListeners({ spawner: gh.spawner, retryDelay: '1 minute' })
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* listeners.hold({ gh: 'gh', repo: 'acme/app', number: 12 })
            yield* TestClock.adjust(Duration.zero)
            const asksComment = (call: MemoryCall | undefined) => eventTypesIn(call?.args ?? []).includes(commentEvent)
            assert.lengthOf(gh.calls, 2)
            assert.isTrue(asksComment(gh.calls[0]))
            assert.isFalse(asksComment(gh.calls[1]))
            let minutes = 0
            let starts = 2
            for (const wait of [1, 2, 4, 8, 16, 32, 60, 60]) {
              yield* TestClock.adjust(`${wait} minutes`)
              minutes += wait
              starts += 2
              assert.lengthOf(gh.calls, starts)
              assert.strictEqual(gh.calls[starts - 2]?.at, minutes * 60_000)
              assert.strictEqual(gh.calls[starts - 1]?.at, minutes * 60_000)
              assert.isTrue(asksComment(gh.calls[starts - 2]))
              assert.isFalse(asksComment(gh.calls[starts - 1]))
            }
            const info = logs.filter(line => line.level === 'Info')
            assert.lengthOf(info, 1, 'one info line for the listener')
            assert.include(info[0]?.text ?? '', 'update gh')
            assert.lengthOf(
              logs.filter(line => line.level === 'Debug'),
              8,
            )
          }),
        )
      }),
      logs,
    )
  })

  it.effect('a stream that listened and stayed up resets the retry wait to the base delay', () => {
    const logs: Array<LogLine> = []
    return collectingLogs(
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>()
        let eventStarts = 0
        const gh = memoryGh(({ args }) => {
          if (args[0] !== 'event' || args[1] !== 'listen') return undefined
          eventStarts += 1
          if (eventStarts === 3) return { stderr: 'Listening for events.\n', ends: Deferred.await(gate) }
          return { stderr: 'unknown command "event" for "gh"\n', code: 1 }
        })
        const listeners = yield* makePullRequestListeners({ spawner: gh.spawner, retryDelay: '1 minute' })
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* listeners.hold({ gh: 'gh', repo: 'acme/app', number: 12 })
            yield* TestClock.adjust(Duration.zero)
            assert.lengthOf(gh.calls, 2)
            assert.deepStrictEqual(
              gh.calls.map(call => call.at),
              [0, 0],
            )
            yield* TestClock.adjust('1 minute')
            yield* settle
            assert.lengthOf(gh.calls, 3)
            assert.strictEqual(gh.calls[2]?.at, 60_000)
            assert.isTrue(eventTypesIn(gh.calls[2]?.args ?? []).includes(commentEvent), 'a run after a break asks for six types again')
            yield* TestClock.adjust('1 minute')
            yield* Deferred.succeed(gate, undefined)
            yield* settle
            assert.lengthOf(gh.calls, 3, 'the listener waits after the stream stops')
            yield* TestClock.adjust('59 seconds')
            assert.lengthOf(gh.calls, 3, 'the held stream reset the wait to the one-minute base')
            yield* TestClock.adjust('1 second')
            assert.lengthOf(gh.calls, 5, 'the six-type stream refused and the five-type stream followed at once')
            assert.deepStrictEqual(
              gh.calls.slice(3).map(call => call.at),
              [180_000, 180_000],
            )
            assert.isTrue(eventTypesIn(gh.calls[3]?.args ?? []).includes(commentEvent))
            assert.isFalse(eventTypesIn(gh.calls[4]?.args ?? []).includes(commentEvent))
          }),
        )
      }),
      logs,
    )
  })

  /** A PR snapshot with `count` comments: the look reads them, and no event line says so. */
  const commentedView = (head: string, count: number) => ({
    ...view(head),
    comments: Array.from({ length: count }, (_, index) => ({ body: `note ${index + 1}` })),
  })

  /**
   * A listener that is attached: gh prints the listening line, and the test offers the lines gh prints after it (on
   * stdout, its events; on stderr, its failure and attach lines). `refuseComments` makes gh refuse the comment type.
   */
  const attachedWatch = (options: { readonly refuseComments: boolean }) =>
    Effect.gen(function* () {
      const stdoutLive = yield* Queue.unbounded<string>()
      const stderrLive = yield* Queue.unbounded<string>()
      const current = { snapshot: commentedView('a1', 0) }
      const gh = memoryGh(({ args }) => {
        if (args[0] === 'pr' && args[1] === 'view') return { stdout: JSON.stringify(current.snapshot) }
        if (args[0] === 'event' && args[1] === 'listen') {
          if (options.refuseComments && eventTypesIn(args).includes(commentEvent)) return { stderr: 'unknown event type: comment.created\n', code: 1 }

          return { stderr: 'Listening for events.\n', stdoutLive, stderrLive, ends: Effect.never }
        }

        return undefined
      })
      const kernel = yield* makeKernel([
        triggersPlugin({
          reconcileInterval: '1 day',
          restartDelay: '1 day',
          pullRequestEvents: 'auto',
          pullRequestEventSettle: '20 millis',
          pullRequestListenerRetryDelay: '1 hour',
        }),
      ]).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, gh.spawner))

      return { gh, kernel, current, stdoutLive, stderrLive }
    })

  const listenedAndLooked = (watch: { readonly gh: { readonly calls: ReadonlyArray<MemoryCall> } }, listens: number) =>
    Effect.gen(function* () {
      yield* until(
        Effect.sync(() => ({ views: prViewCalls(watch.gh.calls).length, listens: listenCalls(watch.gh.calls).length })),
        seen => seen.views >= 1 && seen.listens >= listens,
      )
      yield* settle
      yield* TestClock.adjust('25 millis')
    })

  it.effect(
    'a listener attached with all six types: no look at a minute, a look by five minutes finds a comment no event came for, and a comment event line wakes a look at once',
    () =>
      Effect.gen(function* () {
        const watch = yield* attachedWatch({ refuseComments: false })
        const { events } = yield* startSource(watch.kernel, 'comment-six', { repo: 'acme/app', number: 12, gh: 'gh' })
        yield* listenedAndLooked(watch, 1)
        assert.lengthOf(prViewCalls(watch.gh.calls), 2, 'the listening line wakes one look')
        yield* TestClock.adjust('1 minute')
        assert.lengthOf(prViewCalls(watch.gh.calls), 2, 'a listener that hears comments does not look at a minute')
        watch.current.snapshot = commentedView('a1', 1)
        yield* TestClock.adjust('4 minutes')
        assert.lengthOf(prViewCalls(watch.gh.calls), 3, 'the five-minute look finds the comment')
        yield* settle
        assert.include((yield* drainEvents(events)).map(keyOf), 'pr:acme/app#12:comment:1', 'no event came for the comment: the look found it')
        watch.current.snapshot = commentedView('a1', 2)
        yield* Queue.offer(watch.stdoutLive, '{"event":"com.github.pull_request.comment.created.v1"}\n')
        yield* settle
        yield* TestClock.adjust('25 millis')
        assert.lengthOf(prViewCalls(watch.gh.calls), 4, 'a comment event line wakes a look at once')
        yield* settle
        assert.include((yield* drainEvents(events)).map(keyOf), 'pr:acme/app#12:comment:2')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )

  it.effect(
    'after the fallback to the five documented types a look comes within a minute',
    () =>
      Effect.gen(function* () {
        const watch = yield* attachedWatch({ refuseComments: true })
        yield* startSource(watch.kernel, 'comment-five', { repo: 'acme/app', number: 12, gh: 'gh' })
        yield* listenedAndLooked(watch, 2)
        assert.lengthOf(listenCalls(watch.gh.calls), 2, 'the six-type stream was refused, the five-type stream took over')
        assert.lengthOf(prViewCalls(watch.gh.calls), 2, 'the listening line wakes one look')
        yield* TestClock.adjust('1 minute')
        assert.lengthOf(prViewCalls(watch.gh.calls), 3, 'the five documented types do not hear comments, so the look is on the minute')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )

  it.effect(
    'a failure line while a five-minute look is pending moves that look up, then looks every minute until the listener is attached again',
    () =>
      Effect.gen(function* () {
        const watch = yield* attachedWatch({ refuseComments: false })
        yield* startSource(watch.kernel, 'comment-failed', { repo: 'acme/app', number: 12, gh: 'gh' })
        yield* listenedAndLooked(watch, 1)
        assert.lengthOf(prViewCalls(watch.gh.calls), 2)
        yield* Queue.offer(watch.stderrLive, 'Event stream failed, reconnecting: connection reset by peer\n')
        yield* settle
        yield* TestClock.adjust('25 millis')
        assert.lengthOf(prViewCalls(watch.gh.calls), 3, 'the failure line moves the pending five-minute look up')
        yield* TestClock.adjust('59 seconds')
        assert.lengthOf(prViewCalls(watch.gh.calls), 3)
        yield* TestClock.adjust('1 second')
        assert.lengthOf(prViewCalls(watch.gh.calls), 4, 'not attached: the look is on the minute')
        yield* TestClock.adjust('1 minute')
        assert.lengthOf(prViewCalls(watch.gh.calls), 5, 'it keeps looking every minute')
        assert.lengthOf(listenCalls(watch.gh.calls), 1, 'the same process is still the only listener')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )

  it.effect(
    'the same process printing the listening line again after a failure takes one full look at once, which finds a comment made during the cut',
    () =>
      Effect.gen(function* () {
        const watch = yield* attachedWatch({ refuseComments: false })
        const { events } = yield* startSource(watch.kernel, 'comment-reattached', { repo: 'acme/app', number: 12, gh: 'gh' })
        yield* listenedAndLooked(watch, 1)
        yield* Queue.offer(watch.stderrLive, 'Could not attach the event stream, retrying: 502 Bad Gateway\n')
        yield* settle
        yield* TestClock.adjust('25 millis')
        assert.lengthOf(prViewCalls(watch.gh.calls), 3, 'the failure line gets one look')
        watch.current.snapshot = commentedView('a1', 1)
        yield* Queue.offer(watch.stderrLive, 'Listening for events.\n')
        yield* settle
        yield* TestClock.adjust('25 millis')
        assert.lengthOf(prViewCalls(watch.gh.calls), 4, 'a repeated listening line takes one full look at once')
        yield* settle
        assert.include((yield* drainEvents(events)).map(keyOf), 'pr:acme/app#12:comment:1', 'the look after the cut finds the comment made during it')
        assert.lengthOf(listenCalls(watch.gh.calls), 1, 'no new gh event listen starts: the same process attached again')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )

  it.effect(
    'a wait for merged alone does not look before five minutes while the listener is listening',
    () => {
      const gh = memoryGh(({ args }) => {
        if (args[0] === 'pr' && args[1] === 'view') return { stdout: JSON.stringify(view('a1')) }
        if (args[0] === 'event' && args[1] === 'listen') return { stderr: 'Listening for events.\n', ends: Effect.never }
        return undefined
      })

      return Effect.gen(function* () {
        const kernel = yield* makeKernel([
          triggersPlugin({
            reconcileInterval: '1 day',
            restartDelay: '1 day',
            pullRequestEvents: 'auto',
            pullRequestEventSettle: '20 millis',
            pullRequestListenerRetryDelay: '1 hour',
          }),
        ]).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, gh.spawner))
        yield* startSource(kernel, 'merged-five-minutes', { repo: 'acme/app', number: 12, events: ['merged'], gh: 'gh' })
        yield* until(
          Effect.sync(() => ({ views: prViewCalls(gh.calls).length, listens: listenCalls(gh.calls).length })),
          seen => seen.views >= 1 && seen.listens >= 1,
        )
        yield* TestClock.adjust('25 millis')
        // The listening line is not news about the pull request, so it does not make the next look a minute away.
        yield* TestClock.adjust('1 minute')
        assert.lengthOf(prViewCalls(gh.calls), 2, 'a merged-only wait does not look before five minutes')
        yield* TestClock.adjust('4 minutes')
        const views = prViewCalls(gh.calls)
        assert.lengthOf(views, 3)
        assert.strictEqual((views[2]?.at ?? 0) - (views[1]?.at ?? 0), 300_000)
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database)))
    },
    15_000,
  )
})

describe('wake.me on checks', () => {
  it.effect(
    'wake.me on checks says in its answer that no checks yet is not an event, and a merged wait does not',
    () => {
      const gh = memoryGh(() => undefined)

      return Effect.gen(function* () {
        const { db } = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<Recorded>>([])
        const kernel = yield* boot({ db, calls, triggers: { reconcileInterval: '1 day', restartDelay: '1 day' } }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, gh.spawner),
        )
        const thread = yield* as(kernel.invoke(threadsCreate, { title: 'waits for checks' }))
        const armed = yield* as(kernel.invoke(wakeMe, { threadId: thread.id, on: 'pr', target: 'acme/app#12', event: 'checks' }))
        assert.include(
          armed.summary,
          'No checks yet is not an event: this wakes when the checks have finished, and stays quiet while the pull request has none.',
        )
        const merged = yield* as(kernel.invoke(wakeMe, { threadId: thread.id, on: 'pr', target: 'acme/app#12', event: 'merged' }))
        assert.notInclude(merged.summary, 'No checks yet')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database)))
    },
    15_000,
  )

  it.effect(
    'a checks wait fires once, when a head with no checks gets a finished check, and stays quiet on equal looks',
    () => {
      let snapshot: ReturnType<typeof view> = view('a1')
      const gh = memoryGh(call => (call.args[0] === 'pr' && call.args[1] === 'view' ? { stdout: JSON.stringify(snapshot) } : undefined))
      // One minute per step, so each look on the way runs; `none` when nothing fired in the time.
      const nextWithin = (next: Effect.Effect<Fire>, minutes: number) =>
        Effect.raceFirst(
          Effect.asSome(next),
          Effect.as(
            Effect.forEach(Array.from({ length: minutes }), () => TestClock.adjust('1 minute'), { discard: true }),
            Option.none<Fire>(),
          ),
        )

      return Effect.gen(function* () {
        const { db } = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<Recorded>>([])
        const kernel = yield* boot({ db, calls, spawner: gh.spawner, triggers: { reconcileInterval: '1 day', restartDelay: '1 day' } })
        const thread = yield* as(kernel.invoke(threadsCreate, { title: 'waits for checks' }))
        yield* as(kernel.invoke(wakeMe, { threadId: thread.id, on: 'pr', target: 'acme/app#12', event: 'checks' }))
        const fires = yield* supervise(kernel)

        // The first look only records a finished head: nothing fires.
        assert.isTrue(Option.isNone(yield* nextWithin(fires.next, 10)), 'the first look only records a finished head: nothing fires')
        // A push to a head with no checks yet is not a finished check: it fires nothing, however many looks follow.
        snapshot = { ...view('b2'), statusCheckRollup: [] }
        assert.isTrue(Option.isNone(yield* nextWithin(fires.next, 10)), 'a push to a head with no checks yet fires nothing')
        snapshot = view('b2')
        const fired = Option.getOrThrow(yield* nextWithin(fires.next, 5))
        assert.strictEqual(fired.event.key, 'pr:acme/app#12:checks:b2:passing')
        assert.isTrue(Option.isNone(yield* nextWithin(fires.next, 10)), 'equal looks after the finished check fire nothing')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
    },
    30_000,
  )
})
