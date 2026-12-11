import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'

/**
 * What the recorded `claude` 2.1.332 / 2.1.314 live sessions prove (fixtures/claude-live, plans/work/claude-runtime.md
 * S0). Each case reads one capture and states the behaviour the long-lived Claude runtime is built on; a newer CLI that
 * breaks one fails here once its capture is re-recorded with poc/claude-live-capture.
 */

const CaptureRecord = Schema.Struct({ t: Schema.Number, dir: Schema.String, data: Schema.Json })
const decodeRecord = Schema.decodeUnknownSync(Schema.fromJsonString(CaptureRecord))

const SentUser = Schema.Struct({ type: Schema.Literal('user'), uuid: Schema.String, priority: Schema.optionalKey(Schema.String) })
const Lifecycle = Schema.Struct({ type: Schema.Literal('command_lifecycle'), command_uuid: Schema.String, state: Schema.String })
const Result = Schema.Struct({
  type: Schema.Literal('result'),
  subtype: Schema.String,
  stop_reason: Schema.NullOr(Schema.String),
  /** Absent on a wake turn's result: no message started it. */
  user_message_uuids: Schema.optionalKey(Schema.Array(Schema.String)),
})
const TaskNotification = Schema.Struct({ type: Schema.Literal('system'), subtype: Schema.Literal('task_notification'), task_id: Schema.String })
const ControlResponse = Schema.Struct({
  type: Schema.Literal('control_response'),
  response: Schema.Struct({ request_id: Schema.String, response: Schema.Struct({ still_queued: Schema.optionalKey(Schema.Array(Schema.String)) }) }),
})
const ControlCancel = Schema.Struct({ type: Schema.Literal('control_cancel_request'), request_id: Schema.String })
const Exit = Schema.Struct({ code: Schema.NullOr(Schema.Number) })

type Entry = { readonly at: number; readonly dir: string; readonly data: typeof Schema.Json.Type }

const pick =
  <A>(decode: (data: typeof Schema.Json.Type) => Option.Option<A>, dir: string) =>
  (entries: ReadonlyArray<Entry>) =>
    entries.flatMap(entry => (entry.dir === dir ? Option.match(decode(entry.data), { onNone: () => [], onSome: value => [{ at: entry.at, value }] }) : []))
const sentUsers = pick(Schema.decodeUnknownOption(SentUser), 'stdin')
const lifecycles = pick(Schema.decodeUnknownOption(Lifecycle), 'stdout')
/** The uuids of the messages written to the CLI, in order: each one named, or the case fails here. */
const sent = (entries: ReadonlyArray<Entry>): ReadonlyArray<string> => sentUsers(entries).map(each => each.value.uuid)
const nth = (uuids: ReadonlyArray<string>, index: number) => {
  const uuid = uuids[index]
  assert.isDefined(uuid, `the capture wrote message ${index + 1}`)
  return uuid ?? ''
}
const results = pick(Schema.decodeUnknownOption(Result), 'stdout')
const notifications = pick(Schema.decodeUnknownOption(TaskNotification), 'stdout')
const controlResponses = pick(Schema.decodeUnknownOption(ControlResponse), 'stdout')
const cancels = pick(Schema.decodeUnknownOption(ControlCancel), 'stdout')
const exits = pick(Schema.decodeUnknownOption(Exit), 'exit')

const read = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(yield* path.fromFileUrl(new URL('./fixtures/claude-live/', import.meta.url)), `${name}.ndjson`)
    const text = yield* fs.readFileString(file)
    return text
      .split('\n')
      .filter(line => line !== '')
      .map((line, at): Entry => {
        const record = decodeRecord(line)
        return { at, dir: record.dir, data: record.data }
      })
  })

const states = (entries: ReadonlyArray<Entry>, uuid: string) =>
  lifecycles(entries).flatMap(each => (each.value.command_uuid === uuid ? [each.value.state] : []))

describe('recorded claude live sessions', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('one process answers two messages in turn, each result naming its own uuid', () =>
      Effect.gen(function* () {
        const entries = yield* read('two-turns')
        const uuids = sent(entries)
        const first = nth(uuids, 0)
        const second = nth(uuids, 1)
        assert.deepStrictEqual(
          results(entries).map(each => each.value.user_message_uuids),
          [[first], [second]],
        )
        assert.deepStrictEqual(states(entries, first), ['queued', 'started', 'completed'])
        assert.strictEqual(entries.filter(entry => entry.dir === 'spawn').length, 1)
      }),
    )

    it.effect('priority next during a running tool joins the running turn: one result lists both uuids', () =>
      Effect.gen(function* () {
        const entries = yield* read('priority-next-during-running-tool')
        const uuids = sent(entries)
        const turn = nth(uuids, 0)
        const steer = nth(uuids, 1)
        assert.deepStrictEqual(
          results(entries).map(each => each.value.user_message_uuids),
          [[turn, steer]],
        )
      }),
    )

    it.effect('priority later during a running tool waits for the turn and runs as its own turn', () =>
      Effect.gen(function* () {
        const entries = yield* read('priority-later-during-running-tool')
        const uuids = sent(entries)
        const turn = nth(uuids, 0)
        const steer = nth(uuids, 1)
        assert.deepStrictEqual(
          results(entries).map(each => each.value.user_message_uuids),
          [[turn], [steer]],
        )
      }),
    )

    it.effect('priority next with no tool barrier left becomes the next turn, not part of this one', () =>
      Effect.gen(function* () {
        const entries = yield* read('priority-next-during-final-request')
        const uuids = sent(entries)
        const turn = nth(uuids, 0)
        const steer = nth(uuids, 1)
        assert.deepStrictEqual(
          results(entries).map(each => each.value.user_message_uuids),
          [[turn], [steer]],
        )
      }),
    )

    it.effect('priority now does not stop a running tool: it waits for it, then cancels the turn and runs the steer', () =>
      Effect.gen(function* () {
        const entries = yield* read('priority-now-during-sleep')
        const uuids = sent(entries)
        const turn = nth(uuids, 0)
        const steer = nth(uuids, 1)
        const [cancelled, answered] = results(entries)
        assert.deepStrictEqual(cancelled?.value.user_message_uuids, [turn])
        assert.strictEqual(cancelled?.value.stop_reason, 'tool_use')
        assert.include(states(entries, turn), 'cancelled')
        assert.deepStrictEqual(answered?.value.user_message_uuids, [steer])
        // The tool's own completion comes before the cancelled result: `now` waited the whole tool out.
        const toolDone = notifications(entries)[0]
        assert.isDefined(toolDone)
        assert.isBelow(toolDone?.at ?? Number.POSITIVE_INFINITY, cancelled?.at ?? 0)
      }),
    )

    it.effect('an interrupt stops a running tool, keeps the process, and runs the messages still queued', () =>
      Effect.gen(function* () {
        const entries = yield* read('interrupt-with-queued-later')
        const uuids = sent(entries)
        const turn = nth(uuids, 0)
        const queued = nth(uuids, 1)
        assert.deepStrictEqual(controlResponses(entries)[0]?.value.response.response.still_queued, [queued])
        const [interrupted, next] = results(entries)
        assert.strictEqual(interrupted?.value.subtype, 'error_during_execution')
        assert.deepStrictEqual(interrupted?.value.user_message_uuids, [turn])
        assert.deepStrictEqual(next?.value.user_message_uuids, [queued])
        assert.isEmpty(notifications(entries), 'the interrupted tool never reported completion')
      }),
    )

    it.effect('an interrupt during a held permission ask cancels the ask and the same process answers the next message', () =>
      Effect.gen(function* () {
        const entries = yield* read('interrupt-held-permission')
        const uuids = sent(entries)
        const followUp = nth(uuids, 1)
        assert.lengthOf(cancels(entries), 1)
        const [interrupted, next] = results(entries)
        assert.strictEqual(interrupted?.value.subtype, 'error_during_execution')
        assert.deepStrictEqual(next?.value.user_message_uuids, [followUp])
        assert.lengthOf(
          entries.filter(entry => entry.dir === 'spawn'),
          1,
        )
      }),
    )

    it.effect('a uuid the session already answered is not run again after --resume', () =>
      Effect.gen(function* () {
        const entries = yield* read('resume-same-uuid')
        const uuids = sent(entries)
        const first = nth(uuids, 0)
        const repeated = nth(uuids, 1)
        const fresh = nth(uuids, 2)
        assert.strictEqual(repeated, first)
        assert.deepStrictEqual(
          results(entries).map(each => each.value.user_message_uuids),
          [[first], [fresh]],
        )
        assert.deepStrictEqual(states(entries, first), ['queued', 'started', 'completed', 'completed'])
      }),
    )

    for (const name of ['background-agent-late', 'real-background-agent'])
      it.effect(`${name}: a background agent finishing after the turn's result wakes a turn whose result names no message`, () =>
        Effect.gen(function* () {
          const entries = yield* read(name)
          const uuids = sent(entries)
          const launch = nth(uuids, 0)
          const [launched, wake] = results(entries)
          assert.deepStrictEqual(launched?.value.user_message_uuids, [launch])
          assert.isDefined(wake)
          assert.notProperty(wake?.value, 'user_message_uuids', 'no message started the wake turn')
          const late = notifications(entries).find(each => each.at > (launched?.at ?? 0))
          assert.isDefined(late)
          assert.isBelow(late?.at ?? Number.POSITIVE_INFINITY, wake?.at ?? 0)
        }),
      )

    it.effect('with stdin closed after the result, the CLI waits for its background agent before it exits', () =>
      Effect.gen(function* () {
        const entries = yield* read('background-agent-stdin-closed')
        const late = notifications(entries)[0]
        const [exit] = exits(entries)
        assert.isDefined(late)
        assert.strictEqual(exit?.value.code, 0)
        assert.isBelow(late?.at ?? Number.POSITIVE_INFINITY, exit?.at ?? 0)
        assert.lengthOf(results(entries), 2)
      }),
    )
  })
})
