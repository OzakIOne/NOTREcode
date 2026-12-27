import { Option, Schema } from 'effect'
import { setup } from 'xstate'
import { CloudSessionState } from './contracts.ts'

const noPayload = Schema.toStandardSchemaV1(Schema.Struct({}))

/**
 * Which change of state is legal; the callers own the effects. Three rules live here. Only a state whose turn is proven
 * over takes `send`. Losing the CLI before it confirmed the message is `unsure`, after it `unfollowed`, never `failed`.
 * What the CLI or a person proves later may still settle a doubtful state.
 */
const machine = setup({
  schemas: {
    events: {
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
    },
  },
}).createMachine({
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

const decodeState = Schema.decodeUnknownOption(CloudSessionState)

/** The state an event leads to, or null when the current one does not take it. */
export const cloudStep = (state: CloudSessionState, event: CloudSessionEvent): CloudSessionState | null => {
  const snapshot = machine.resolveState({ value: state })
  if (!snapshot.can({ type: event })) return null
  const [next] = machine.transition(snapshot, { type: event })

  return Option.getOrNull(decodeState(next.value))
}
