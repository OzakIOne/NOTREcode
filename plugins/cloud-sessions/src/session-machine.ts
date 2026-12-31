import { Option, Schema } from 'effect'
import { type AnyMachineSnapshot, type AnyStateMachine, setup, transition } from 'xstate'
import { type CloudProvider, CloudSessionState } from './contracts.ts'

const noPayload = Schema.toStandardSchemaV1(Schema.Struct({}))

/**
 * The events both machines read. Each machine takes only the ones its provider can prove, and the callers own the effects.
 * Three rules hold for every provider: only a state whose turn is proven over takes `send`; losing the CLI before it
 * confirmed the message is `unsure`, after it `unfollowed`, never `failed`; and what the CLI or a person proves later may
 * still settle a doubtful state.
 */
const events = {
  send: noPayload,
  accepted: noPayload,
  completed: noPayload,
  failed: noPayload,
  notSent: noPayload,
  lost: noPayload,
  asked: noPayload,
  stopAsked: noPayload,
  sawRunning: noPayload,
  sawEnded: noPayload,
  sawNothing: noPayload,
  queued: noPayload,
}
const machines = setup({ schemas: { events } })

/** Codex: its turn streams its own end, so `completed` and `failed` settle it. */
const codex = machines.createMachine({
  id: 'cloud-session',
  version: '1',
  initial: 'sending',
  states: {
    sending: {
      on: {
        accepted: { target: 'running' },
        completed: { target: 'finished' },
        failed: { target: 'failed' },
        notSent: { target: 'not-sent' },
        lost: { target: 'unsure' },
        asked: { target: 'waiting' },
      },
    },
    running: {
      on: {
        completed: { target: 'finished' },
        failed: { target: 'failed' },
        lost: { target: 'unfollowed' },
        asked: { target: 'waiting' },
        stopAsked: { target: 'stop-asked' },
      },
    },
    unfollowed: {
      on: {
        accepted: { target: 'running' },
        completed: { target: 'finished' },
        failed: { target: 'failed' },
        asked: { target: 'waiting' },
        sawEnded: { target: 'finished' },
      },
    },
    unsure: {
      on: {
        accepted: { target: 'running' },
        completed: { target: 'finished' },
        failed: { target: 'failed' },
        notSent: { target: 'not-sent' },
        asked: { target: 'waiting' },
        sawRunning: { target: 'unfollowed' },
        sawEnded: { target: 'finished' },
        sawNothing: { target: 'not-sent' },
      },
    },
    // No `completed`, `failed` or `lost`: Codex ends its process to say that it waits (`codex-follow.ts`, `CodexWords.end`),
    // so once a session reads as waiting nothing here follows it any more, and only a person can say how it went on.
    waiting: { on: { sawRunning: { target: 'unfollowed' }, sawEnded: { target: 'finished' } } },
    'stop-asked': {
      on: {
        completed: { target: 'finished' },
        failed: { target: 'failed' },
        asked: { target: 'waiting' },
        sawRunning: { target: 'unfollowed' },
        sawEnded: { target: 'finished' },
      },
    },
    finished: { on: { send: { target: 'sending' } } },
    failed: { on: { send: { target: 'sending' } } },
    'not-sent': { on: { send: { target: 'sending' } } },
  },
})

/**
 * Claude Code: `claude -p --cloud` queues the message and exits, so a turn is never seen to end. A message that reached the
 * queue is `queued`, which is never done. No stop: Claude has none from here.
 */
const claude = machines.createMachine({
  id: 'claude-cloud-session',
  version: '1',
  initial: 'sending',
  states: {
    sending: {
      on: {
        queued: { target: 'queued' },
        notSent: { target: 'not-sent' },
        failed: { target: 'failed' },
        lost: { target: 'unsure' },
      },
    },
    unfollowed: { on: { send: { target: 'sending' } } },
    queued: { on: { send: { target: 'sending' } } },
    unsure: {
      on: {
        queued: { target: 'queued' },
        sawRunning: { target: 'unfollowed' },
        sawEnded: { target: 'queued' },
        sawNothing: { target: 'not-sent' },
      },
    },
    failed: { on: { send: { target: 'sending' } } },
    'not-sent': { on: { send: { target: 'sending' } } },
  },
})

export type CloudSessionEvent =
  | 'send'
  | 'accepted'
  | 'completed'
  | 'failed'
  | 'notSent'
  | 'lost'
  | 'asked'
  | 'stopAsked'
  | 'sawRunning'
  | 'sawEnded'
  | 'sawNothing'
  | 'queued'

const decodeState = Schema.decodeUnknownOption(CloudSessionState)

const machineOf = (provider: CloudProvider) => (provider === 'claude' ? claude : codex)

/**
 * The state an event leads to for this provider, or null when the current one does not take it. A state the provider's
 * machine does not know is null too: it cannot come from this installation's own writes.
 */
export const cloudStep = (state: CloudSessionState, event: CloudSessionEvent, provider: CloudProvider): CloudSessionState | null =>
  stepWith(machineOf(provider), state, event)

const stepWith = (machine: AnyStateMachine, state: CloudSessionState, event: CloudSessionEvent): CloudSessionState | null => {
  let snapshot: AnyMachineSnapshot
  try {
    snapshot = machine.resolveState({ value: state })
  } catch {
    return null
  }
  if (!snapshot.can({ type: event })) return null
  const [next] = transition(machine, snapshot, { type: event })

  return Option.getOrNull(decodeState(next.value))
}
