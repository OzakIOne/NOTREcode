import { agentStopBackgroundCommand } from '@notrecode/agent-loop/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { Effect, Schema } from 'effect'
import { BackgroundOutputNotice } from '../background-output-notice.ts'
import type { ContributionDomain } from './sources.ts'

const WithMessage = Schema.Struct({ message: Schema.String })

/** What a Stop that did not stop its command said, in a sentence: the error's message, when it has one. */
const reasonOf = (error: unknown): string => (Schema.is(WithMessage)(error) ? error.message : 'Claude Code did not say that it ended.')

/**
 * The person's row of a command (`background-output-notice.ts`) says how its Stop ended when the Stop did not stop it. A
 * stop Claude Code confirmed is told by the command's own end line, so a success that stopped it writes nothing here.
 * Only a row this process made is updated; any other call writes none.
 */
const stopRows = contribute(agentStopBackgroundCommand).observe({
  name: 'background-output-stop-row',
  tap: event => {
    if (event._tag === 'Succeeded')
      return event.output.stopped
        ? Effect.void
        : BackgroundOutputNotice.stopFailed({ threadId: event.input.threadId, callId: event.input.id, reason: event.output.text, state: 'ended' })
    if (event._tag === 'Failed')
      return BackgroundOutputNotice.stopFailed({ threadId: event.input.threadId, callId: event.input.id, reason: reasonOf(event.error), state: 'unstopped' })
    return Effect.void
  },
})

export const backgroundOutputDomain: ContributionDomain = { file: 'background-output.ts', order: 10, build: () => [stopRows] }
