import { type Invocation, type Participant, Participants } from '@notrecode/kernel/invocation'
import { Clock, Effect, FileSystem, Path } from 'effect'

/**
 * Who asked for a restart, and why. A restart once read `human local` in every record, whoever had asked: a person, an
 * agent's shell or the server's own updater (2026-12-24, 12:24: nobody could say afterwards who restarted it).
 */
export interface RestartAsk {
  readonly by: string
  readonly reason?: string | undefined
}

/** One line, whatever a caller wrote as its reason: the log is read line by line. */
const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim().slice(0, 300)

const participantLine = (participant: Participant): string =>
  `${participant.kind} ${participant.id}${participant.installation === undefined ? '' : ` of installation ${participant.installation}`}${
    participant.onBehalfOf === undefined ? '' : `, for ${participantLine(participant.onBehalfOf)}`
  }`

/**
 * The caller of an operation in words. The kernel calls a caller nobody named `human local`; without a channel that is a
 * default, not a fact, so the line says it is not known rather than naming a person.
 */
const byInvocation = (invocation: Invocation): string => {
  const { participant, channel } = invocation
  const thread = invocation.scope.thread === undefined ? '' : `, thread ${invocation.scope.thread}`
  if (Participants.actsAsPerson(participant) && channel === undefined)
    return `an unknown caller (recorded as ${participantLine(participant)}, no channel)${thread}`
  return `${participantLine(participant)}${channel === undefined ? '' : ` from ${channel}`}${thread}`
}

const clock = (at: number) => {
  const date = new Date(at)

  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(part => String(part).padStart(2, '0')).join(':')
}

const line = (input: { readonly at: number; readonly ask: RestartAsk; readonly pid: number; readonly build: string }) =>
  `restart asked ${clock(input.at)} by ${oneLine(input.ask.by)}${
    input.ask.reason === undefined || input.ask.reason.trim() === '' ? '' : `, because ${oneLine(input.ask.reason)}`
  } · replaces pid ${String(input.pid)} on ${input.build}`

/** Writes the ask to the server's log before the next server starts, so a restart that fails says who asked too. A log that cannot be written never stops a restart. */
const record = Effect.fn('restart ask record')(
  function* (input: { readonly home: string; readonly ask: RestartAsk; readonly pid: number; readonly build: string }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const log = path.join(input.home, 'logs', 'serve.log')
    yield* Effect.annotateCurrentSpan({ by: input.ask.by, reason: input.ask.reason ?? 'none given', build: input.build })
    yield* fs.makeDirectory(path.dirname(log), { recursive: true, mode: 0o700 })
    yield* fs.writeFileString(log, `${line({ ...input, at: yield* Clock.currentTimeMillis })}\n`, { flag: 'a', mode: 0o600 })
  },
  Effect.catch(error => Effect.logWarning(`the restart goes on, but who asked for it could not be logged: ${error.message}`)),
)

export const RestartAsks = { byInvocation, clock, line, record } as const
