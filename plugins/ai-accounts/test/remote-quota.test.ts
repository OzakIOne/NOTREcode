import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { accountsAdd, accountsQuota } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/**
 * A CLI whose usage command answers only once its stdin reaches end-of-file: the shape a one-reply probe has
 * (`opencode api GET …`, and any CLI that reads stdin before it prints). Written inline so no fixture file runs real
 * commands: it reads its stdin, then prints OpenCode's three Go windows.
 */
const answersOnEof = `
process.stdin.resume()
process.stdin.on('end', () => {
  process.stdout.write(${JSON.stringify(
    `${JSON.stringify({
      location: 'workspace',
      data: {
        workspace: { id: 'fake-workspace' },
        go: {
          rolling: { percent: 25, limited: false, resetsAt: null },
          weekly: { percent: 50, limited: false, resetsAt: null },
          monthly: { percent: 10, limited: false, resetsAt: null },
        },
        budgets: [],
      },
    })}\n`,
  )})
})
`

/** The shape of the fleet plugin's `fleet.run`, which ai-accounts calls by id. */
const fleetRun = defineOperation({
  id: 'fleet.run',
  kind: 'mutation',
  input: Schema.Struct({
    command: Schema.String,
    workerId: Schema.optionalKey(Schema.String),
    placement: Schema.optionalKey(Schema.String),
    timeoutMs: Schema.optionalKey(Schema.Number),
  }),
  output: Schema.Struct({
    placement: Schema.Struct({ workerId: Schema.String }),
    result: Schema.Struct({ exitCode: Schema.NullOr(Schema.Number), stdout: Schema.String, stderr: Schema.String }),
  }),
})

/** The shape of the fleet plugin's `fleet.exec` subscription: one frame per output chunk, then exactly one exit. */
const fleetExecEvent = Schema.Union([
  Schema.TaggedStruct('Stdout', { text: Schema.String }),
  Schema.TaggedStruct('Stderr', { text: Schema.String }),
  Schema.TaggedStruct('Applied', { changed: Schema.Number, conflicts: Schema.Array(Schema.String), truncated: Schema.Boolean }),
  Schema.TaggedStruct('Exited', {
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.String),
    timedOut: Schema.Boolean,
    ranOn: Schema.String,
  }),
])
type FleetExecEvent = typeof fleetExecEvent.Type

/** The shape of the fleet plugin's `fleet.exec`, which ai-accounts streams by id for an exchange. */
const fleetExec = defineOperation({
  id: 'fleet.exec',
  kind: 'subscription',
  input: Schema.Struct({
    workerId: Schema.String,
    binary: Schema.String,
    args: Schema.Array(Schema.String),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
    stdin: Schema.optionalKey(Schema.String),
    returnEdits: Schema.optionalKey(Schema.Boolean),
    timeoutMs: Schema.optionalKey(Schema.Number),
  }),
  output: fleetExecEvent,
})

/**
 * A worker in this process, holding the real worker's stdin rule: no text means the program's stdin is `ignore`, and a
 * text is written then closed (`plugins/fleet/src/worker.ts`).
 */
const fakeWorker = definePlugin({
  id: 'fake-worker',
  version: '1.0.0',
  operations: [fleetRun, fleetExec],
  setup: Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return [
      contribute(fleetRun).impl({
        name: 'here',
        run: input =>
          Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* spawner.spawn(ChildProcess.make('/bin/sh', ['-c', input.command], { stdin: 'ignore' }))
              const [exitCode, stdout, stderr] = yield* Effect.all(
                [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
                { concurrency: 'unbounded' },
              )
              return { placement: { workerId: input.workerId ?? 'here' }, result: { exitCode: Number(exitCode), stdout, stderr } }
            }),
          ).pipe(Effect.orDie),
      }),
      contribute(fleetExec).impl({
        name: 'here',
        run: input =>
          Stream.scoped(
            Stream.unwrap(
              Effect.orDie(
                Effect.gen(function* () {
                  const handle = yield* spawner.spawn(
                    ChildProcess.make(input.binary, [...input.args], {
                      env: Object.fromEntries(Object.entries(input.env ?? {}).map(([name, value]) => [name, value ?? undefined])),
                      extendEnv: true,
                      stdin: (input.stdin ?? null) === null ? 'ignore' : 'pipe',
                      stdout: 'pipe',
                      stderr: 'pipe',
                      forceKillAfter: '1 second',
                    }),
                  )
                  if (input.stdin !== undefined) yield* Stream.run(Stream.make(new TextEncoder().encode(input.stdin)), handle.stdin).pipe(Effect.ignore)
                  return Stream.orDie(
                    Stream.merge(
                      Stream.merge(
                        handle.stdout.pipe(
                          Stream.decodeText(),
                          Stream.map((text): FleetExecEvent => ({ _tag: 'Stdout', text })),
                        ),
                        handle.stderr.pipe(
                          Stream.decodeText(),
                          Stream.map((text): FleetExecEvent => ({ _tag: 'Stderr', text })),
                        ),
                      ),
                      Stream.fromEffect(handle.exitCode).pipe(
                        Stream.map((exitCode): FleetExecEvent => ({
                          _tag: 'Exited',
                          exitCode: Number(exitCode),
                          signal: null,
                          timedOut: false,
                          ranOn: input.workerId,
                        })),
                      ),
                    ),
                  )
                }),
              ),
            ),
          ),
      }),
    ]
  }),
})

/** A CLI that never answers and never exits: the probe's bound is the only thing that ends it. */
const silent = 'setInterval(() => {}, 1000)'

/** `readTimeoutMs` bounds the status probe and the quota read alike. */
const kernelWithWorker = (script = answersOnEof, readTimeoutMs?: number) =>
  accountsKernel({
    accounts: {
      cli: { opencode: { binary: process.execPath, args: ['-e', script] } },
      cliTimeoutMs: 10_000,
      ...(readTimeoutMs === undefined ? {} : { probeTimeoutMs: readTimeoutMs, quotaReadTimeoutMs: readTimeoutMs }),
    },
    plugins: [fakeWorker],
  })

const windowsOf = (quota: { readonly windows: ReadonlyArray<{ readonly id: string; readonly usedPercent: number }> }) =>
  quota.windows.map(window => [window.id, window.usedPercent])

describe('a quota probe whose CLI answers at end-of-file', () => {
  it.live('reads the windows here, where a probe with no stdin lines starts with its stdin closed', () =>
    Effect.gen(function* () {
      const { kernel } = yield* kernelWithWorker()
      yield* kernel.invoke(accountsAdd, { id: 'opencode-l', kind: 'opencode' })
      const quota = yield* kernel.invoke(accountsQuota, { account: 'opencode-l' })
      assert.deepInclude(quota, { state: 'known', remainingPercent: 50 })
      assert.deepStrictEqual(windowsOf(quota), [
        ['rolling', 25],
        ['weekly', 50],
        ['monthly', 10],
      ])
    }),
  )

  it.live('reads the same windows on a worker, through the exchange fleet.exec streams', () =>
    Effect.gen(function* () {
      const { kernel, profilesRoot } = yield* kernelWithWorker()
      yield* kernel.invoke(accountsAdd, { id: 'opencode-r', kind: 'opencode', host: 'worker-1', profileDir: `${profilesRoot}-worker/opencode-r` })
      const quota = yield* kernel.invoke(accountsQuota, { account: 'opencode-r' })
      assert.deepInclude(quota, { state: 'known', remainingPercent: 50 })
      assert.deepStrictEqual(windowsOf(quota), [
        ['rolling', 25],
        ['weekly', 50],
        ['monthly', 10],
      ])
    }),
  )

  it.live('stays unknown, with what to run by hand, when the CLI really never answers', () =>
    Effect.gen(function* () {
      const { kernel } = yield* kernelWithWorker(silent, 300)
      yield* kernel.invoke(accountsAdd, { id: 'opencode-silent', kind: 'opencode' })
      const quota = yield* kernel.invoke(accountsQuota, { account: 'opencode-silent' })
      assert.strictEqual(quota.state, 'unknown')
      assert.match(quota.reason ?? '', /did not answer within/)
      assert.match(quota.reason ?? '', /run it by hand: .*api\/experimental\/usage\/limits/)
    }),
  )
})
