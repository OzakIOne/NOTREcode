import { TextKit } from '@notrecode/runtime-contracts/text'
import { Effect, type FileSystem, Option, type Path, Schema } from 'effect'
import { LastCleanup, LeftoverFailure } from './contracts.ts'
import { replaceWhole } from './owners.ts'

/**
 * When the automatic clean-up last finished and what it did, kept under the home: the next one counts from it, so a
 * server that restarts more often than the interval still cleans up, and a person reads it without the server's log.
 */

interface Place {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly home: string
}

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(LastCleanup))

const fileOf = (place: Place) => place.path.join(place.home, 'leftovers', 'last-cleanup.json')

/** Null when none ever finished; a file nobody can read fails, because it does not say "never". */
const read = Effect.fn('leftovers last clean-up read')(function* (place: Place) {
  const file = fileOf(place)
  const unreadable = () =>
    new LeftoverFailure({
      message: `could not read ${file}, which says when the automatic clean-up last ran`,
      hint: `Delete ${file}: the next automatic clean-up writes it again.`,
    })
  const text = yield* place.fs.readFileString(file).pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      error => error.reason._tag === 'NotFound',
      () => Effect.succeed(Option.none<string>()),
    ),
    Effect.mapError(unreadable),
  )

  return Option.isNone(text) ? null : yield* decode(text.value).pipe(Effect.mapError(unreadable))
})

const save = (place: Place, last: LastCleanup) =>
  replaceWhole({ fs: place.fs, path: place.path, file: fileOf(place), what: 'the last automatic clean-up' }, `${JSON.stringify(last, null, 2)}\n`)

/**
 * When the next one is due: an interval after the last one ended, and never before a start has had its first minutes. An
 * end in the future (the clock was set back) counts as now, so it cannot hold the next one off for longer than that.
 */
const dueAt = (input: {
  readonly now: number
  readonly startedAt: number
  readonly startDelay: number
  readonly every: number
  readonly ended: number | null
}): number => {
  const settled = input.startedAt + Math.min(input.startDelay, input.every)

  return input.ended === null ? settled : Math.max(settled, Math.min(input.ended, input.now) + input.every)
}

const freed = (last: LastCleanup): string => {
  const known = last.removed.length - last.unmeasured
  const parts = [known > 0 ? `${TextKit.bytes(last.freedBytes)} freed` : '', last.unmeasured > 0 ? `${String(last.unmeasured)} not measured` : '']

  return parts.filter(part => part !== '').join(', ')
}

/**
 * Why nothing went out, in the one clause the person asked for: what the grace period kept back and when the next of
 * those is due. Empty when everything it saw was due, so a sweep that found nothing to remove says only that.
 */
const waiting = (last: LastCleanup, now: number): string => {
  if (last.notDue === 0) return ''
  const due = last.nextDueAt === null ? '' : `, the next is due on ${TextKit.date({ at: last.nextDueAt, now })}`

  return last.removed.length === 0 && last.refused.length === 0
    ? `: none was due yet${due}`
    : `; ${TextKit.plural({ count: last.notDue, one: 'leftover' })} not due yet${due}`
}

/** The state in one or two sentences: the CLI and Settings show these same words. */
const words = (input: { readonly on: boolean; readonly last: LastCleanup | null; readonly now: number }): string => {
  const { on, last, now } = input
  if (last === null)
    return on ? 'Automatic clean-up is on. None has finished yet: the first runs a few minutes after the server starts.' : 'Automatic clean-up is off.'
  const removed = last.removed.length === 0 ? 'removed nothing' : `removed ${String(last.removed.length)} (${freed(last)})`
  const refused = last.refused.length === 0 ? '' : `, could not remove ${String(last.refused.length)}`
  const said = `Last automatic clean-up ${TextKit.moment({ at: last.finishedAt, now })}: looked at ${TextKit.plural({ count: last.listed, one: 'leftover' })}, ${removed}${refused}${waiting(last, now)}.`

  return on ? said : `${said} It is off now.`
}

export const LastCleanups = { read, save, dueAt, words }
