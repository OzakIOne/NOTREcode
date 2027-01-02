import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { inboxList, makeInboxPlugin, notificationsSend } from '@notrecode/inbox'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { awaitApproval, runKind, runsPlugin, runsStart } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, FileSystem, Option, Path, Queue, Schema } from 'effect'
import { type OsNotificationOutcome, osNotificationsPlugin } from '../src/index.ts'

const owner = human('owner')
const ownerRef = { id: 'owner', kind: 'human', installation: null } as const

/**
 * A `forward` script that records each call's argv on one line and exits 0: the stand-in for the desktop notifier, on
 * any platform, so a test proves which rows the one desktop delivery system showed and how many times.
 */
const fakeForward = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'fake-forward-' })
    const log = path.join(bin, 'calls.log')
    const script = ['#!/bin/sh', `printf '%s\\n' "$*" >> "${log}"`, 'exit 0', ''].join('\n')
    const file = path.join(bin, 'forward')
    yield* fs.writeFileString(file, script)
    yield* fs.chmod(file, 0o755)

    const calls = fs.readFileString(log).pipe(
      Effect.map(text => text.split('\n').filter(line => line !== '')),
      Effect.catchTag('PlatformError', () => Effect.succeed([])),
    )
    return { file, calls }
  })

/** The run kind the approval case drives: it parks on a human approval, so the inbox records a `needsApproval` row. */
const approvalRunKind = () =>
  definePlugin({
    id: 'fixture-approval-run',
    version: '1.0.0',
    setup: Effect.succeed([
      ...runKind({
        kind: 'fixture.approval',
        description: 'Waits for a human approval, then completes.',
        input: Schema.Struct({ label: Schema.String }),
        output: Schema.Struct({ label: Schema.String }),
        run: input =>
          Effect.gen(function* () {
            yield* awaitApproval(`approve ${input.label}`)

            return input
          }),
      }),
    ]),
  })

const scenario = (
  title: string,
  input: { readonly desktop: boolean },
  body: (input: {
    readonly kernel: KernelShape
    readonly outcomes: Queue.Queue<OsNotificationOutcome>
    readonly calls: Effect.Effect<ReadonlyArray<string>>
  }) => Effect.Effect<void, unknown>,
) =>
  it.live(
    title,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'inbox.db')
        const { file, calls } = yield* fakeForward()
        const outcomes = yield* Queue.unbounded<OsNotificationOutcome>()
        const host = yield* Host
        // No desktop session at all: on this platform no notifier exists, so only a configured forward command delivers.
        const windows = { ...host, platform: 'win32' as const, env: Effect.succeed({ PATH: '/usr/bin:/bin' }) }
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernelWithBus([
            threadsPlugin,
            runsPlugin(),
            makeInboxPlugin({}),
            approvalRunKind(),
            ...(input.desktop
              ? [
                  osNotificationsPlugin({
                    recipient: owner.participant,
                    forward: [file, 'publish', 'topic', '{title} | {message}'],
                    onOutcome: outcome => Queue.offer(outcomes, outcome).pipe(Effect.asVoid),
                  }),
                ]
              : []),
          ])
          yield* body({ kernel, outcomes, calls })
        }).pipe(Effect.provideService(Host, windows), Effect.provide(SqlitePlatform.node({ filename })))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Each case spawns the forward script once and boots runs + the inbox: a loaded machine needs more than 2 s.
    10_000,
  )

describe('the one desktop delivery system shows inbox rows', () => {
  scenario('a plugin publishes and the desktop shows it through notification-os', { desktop: true }, ({ kernel, outcomes, calls }) =>
    Effect.gen(function* () {
      yield* kernel.invoke(notificationsSend, { participant: ownerRef, title: 'Build done', body: 'All green' }).pipe(withInvocation(owner))
      assert.deepStrictEqual(yield* Queue.take(outcomes), { _tag: 'Shown', backend: 'Command' })
      assert.deepStrictEqual(yield* calls, ['publish topic Build done | All green'])
      assert.deepStrictEqual(
        (yield* kernel.invoke(inboxList, {}).pipe(withInvocation(owner))).items.map(item => item.title),
        ['Build done'],
      )
    }),
  )

  scenario('with notification-os off the same publish still lands in the inbox, with no error', { desktop: false }, ({ kernel }) =>
    Effect.gen(function* () {
      const sent = yield* kernel.invoke(notificationsSend, { participant: ownerRef, title: 'Build done', body: 'All green' }).pipe(withInvocation(owner))
      assert.strictEqual(sent.title, 'Build done')
      assert.deepStrictEqual(
        (yield* kernel.invoke(inboxList, {}).pipe(withInvocation(owner))).items.map(item => [item.kind, item.title]),
        [['notification', 'Build done']],
      )
    }),
  )

  scenario('one run approval is exactly one desktop popup', { desktop: true }, ({ kernel, outcomes, calls }) =>
    Effect.gen(function* () {
      const run = yield* kernel.invoke(runsStart, { kind: 'fixture.approval', input: { label: 'deploy' } }).pipe(withInvocation(owner))
      assert.strictEqual(run.state, 'waitingApproval')
      assert.deepStrictEqual(yield* Queue.take(outcomes), { _tag: 'Shown', backend: 'Command' })
      const lines = yield* calls
      assert.strictEqual(lines.length, 1, 'the row popped once')
      assert.include(lines[0] ?? '', 'Needs you: fixture.approval')
      // Nothing signals an absence: the second popup a double delivery would fork is scheduled by now, so one short wait
      // proves it never comes.
      assert.isTrue(Option.isNone(yield* Effect.timeoutOption(Queue.take(outcomes), '1 second')), 'and not twice')
    }),
  )
})
