import { Array, Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { BaseStatusRules, makeBaseStatusStore } from './base-status.ts'
import type { QueueConfig } from './landing-config.ts'
import { LedgerFormat } from './landing-ledger.ts'
import { type PostMergeFamily, postMergeFamilies } from './post-merge-plan.ts'

/**
 * X1, the scoped post-merge backstop (refusal-2pct, owner-approved 2026-12-14): after main-check's full unit run on a
 * pushed main, only checks whose red M1 can scope by dependency move to this job. It confirms the culprit on its parent
 * and itself from main-check's recorded runs, and the first line is SHADOW: it logs what it would revert and records
 * the escaped line, and never calls the revert. Only `post_merge=revert` reverts the confirmed culprit, and only when
 * no later commit touches its files and the daily red-tree-minutes cap is not reached.
 *
 * It acts only on a record of the whole unit project (`checked *`), and since 2026-12-31 no run on main writes one: the run
 * after the push records the files the gates left out. Until it reads those records it judges nothing.
 */

export const PostMergeIncident = Schema.Struct({
  v: Schema.Literal(1),
  at: Schema.String,
  mode: Schema.Literals(['shadow', 'revert']),
  main: Schema.String,
  culprit: Schema.String,
  parent: Schema.String,
  files: Schema.Array(Schema.String),
  checks: Schema.Array(Schema.String),
  reds: Schema.Array(Schema.String),
  family: Schema.String,
  owner: Schema.String,
  /** Every post-merge red is an escape of the pre-merge gate, counted even when shadow or reverted. */
  escaped: Schema.Boolean,
  reverted: Schema.Boolean,
  revertCommit: Schema.NullOr(Schema.String),
  blocked: Schema.NullOr(Schema.String),
  detectionSeconds: Schema.Number,
  revertSeconds: Schema.NullOr(Schema.Number),
  revertedAt: Schema.NullOr(Schema.String),
})
export type PostMergeIncident = typeof PostMergeIncident.Type

const decodeIncident = Schema.decodeUnknownOption(Schema.fromJsonString(PostMergeIncident))

const lines = (text: string) =>
  Array.filter(
    text.split('\n').map(line => line.trim()),
    line => line !== '',
  )

const fileOf = (id: string) => id.split(' > ')[0] ?? id

/** A red check M1 can scope is moved by this job; anything else stays pre-merge. */
export interface ScopedSelection {
  readonly selected: ReadonlyArray<{ readonly file: string; readonly family: string; readonly reds: ReadonlyArray<string> }>
  readonly skipped: ReadonlyArray<{ readonly file: string; readonly reason: string }>
}

export interface PostMergeRevertInput {
  readonly tip: string
  readonly culprit: string
  readonly checks: ReadonlyArray<string>
  readonly reds: ReadonlyArray<string>
  readonly owner: string
}

export type PostMergeRevertResult = { readonly ok: true; readonly commit: string } | { readonly ok: false; readonly reason: string }

export class PostMergeRules {
  /** Only main-check's complete unit reds, never the system baseline or a red carried from the last main. */
  static unitReds(input: { readonly knownReds: string; readonly systemReds: string }) {
    const parsed = BaseStatusRules.knownReds(input.knownReds)
    if (Option.isNone(parsed)) return Option.none<{ readonly sha: string; readonly complete: boolean; readonly reds: ReadonlyArray<string> }>()
    const system = new Set(lines(input.systemReds))

    return Option.some({
      sha: parsed.value.sha,
      complete: parsed.value.complete,
      reds: Array.filter(parsed.value.reds, id => !system.has(id)),
    })
  }

  static selectScoped(input: {
    readonly reds: ReadonlyArray<string>
    readonly systemReds: ReadonlyArray<string>
    readonly families: ReadonlyArray<PostMergeFamily>
    readonly inputs: ReadonlyMap<string, ReadonlyArray<string> | null>
  }): ScopedSelection {
    const system = new Set(input.systemReds)
    const familyOf = new Map<string, string>()
    for (const family of input.families) for (const check of family.checks) familyOf.set(check, family.name)
    const grouped = new Map<string, Array<string>>()
    for (const id of input.reds) {
      if (system.has(id)) continue
      const file = fileOf(id)
      const group = grouped.get(file) ?? []
      group.push(id)
      grouped.set(file, group)
    }
    const selected: Array<{ readonly file: string; readonly family: string; readonly reds: ReadonlyArray<string> }> = []
    const skipped: Array<{ readonly file: string; readonly reason: string }> = []
    for (const [file, reds] of grouped) {
      const family = familyOf.get(file)
      if (family === undefined) {
        skipped.push({ file, reason: 'not in the moved-check plan' })
        continue
      }
      const inputs = input.inputs.get(file)
      if (inputs === undefined || inputs === null || Array.isReadonlyArrayEmpty(inputs)) {
        skipped.push({ file, reason: 'M1 cannot scope it: no recorded inputs' })
        continue
      }
      selected.push({ file, family, reds })
    }

    return { selected, skipped }
  }

  /**
   * Binary search for the first red revision between the last proven green (exclusive) and the tip: the probe answers
   * red/green from main-check's own record on that sha, and an unknown record stops the search instead of guessing.
   */
  static firstBad(input: {
    readonly commits: ReadonlyArray<string>
    readonly base?: string | undefined
    readonly probe: (sha: string) => Effect.Effect<'red' | 'green' | 'unknown'>
  }): Effect.Effect<Option.Option<{ readonly index: number; readonly sha: string; readonly parent: string }>> {
    return Effect.gen(function* () {
      const last = input.commits.at(-1)
      if (last === undefined) return Option.none()
      const atTip = yield* input.probe(last)
      if (atTip !== 'red') return Option.none()
      let low = 0
      let high = input.commits.length - 1
      while (low < high) {
        const mid = Math.floor((low + high) / 2)
        const sha = input.commits[mid] ?? ''
        const answer = yield* input.probe(sha)
        if (answer === 'unknown') return Option.none()
        if (answer === 'red') high = mid
        else low = mid + 1
      }
      const sha = input.commits[low] ?? ''
      const parent = low === 0 ? (input.base ?? '') : (input.commits[low - 1] ?? '')

      return Option.some({ index: low, sha, parent })
    })
  }

  /** Later commits touching any file the culprit changed make the revert a dependent change, never forced. */
  static revertBlockers(input: {
    readonly culprit: string
    readonly culpritFiles: ReadonlyArray<string>
    readonly later: ReadonlyArray<{ readonly sha: string; readonly files: ReadonlyArray<string> }>
  }): ReadonlyArray<string> {
    if (Array.isReadonlyArrayEmpty(input.culpritFiles)) return [`${input.culprit} changed no files`]
    return Array.flatMap(input.later, entry => {
      const touched = entry.files.filter(file => input.culpritFiles.includes(file))

      return Array.isReadonlyArrayEmpty(touched) ? [] : [`${entry.sha} touches ${touched.join(', ')}`]
    })
  }

  /** One rotating incident owner: a lead from `main_check_leads`, by day, else `main-check`. */
  static owner(input: { readonly leads: ReadonlyArray<string>; readonly at: number }) {
    if (Array.isReadonlyArrayEmpty(input.leads)) return 'main-check'
    const index = Math.floor(input.at / 86_400_000) % input.leads.length

    return input.leads[index] ?? 'main-check'
  }

  /** The consumer's first turn starts the job; then one per window; never when `post_merge=off`. */
  static due(input: { readonly last: number; readonly now: number; readonly every: number; readonly mode: 'off' | 'shadow' | 'revert' }) {
    if (input.mode === 'off') return false

    return input.last === 0 || input.now - input.last >= input.every
  }

  /** Red-tree minutes inside one day: open incidents run to now, reverted ones to their revert time. */
  static redMinutesOnDay(input: { readonly incidents: ReadonlyArray<PostMergeIncident>; readonly dayStartMillis: number; readonly nowMillis: number }) {
    const dayEnd = input.dayStartMillis + 86_400_000
    return input.incidents.reduce((total, incident) => {
      const parsed = Date.parse(incident.at.replace(' ', 'T'))
      if (Number.isNaN(parsed)) return total
      const end = incident.revertedAt === null ? input.nowMillis : Date.parse(incident.revertedAt.replace(' ', 'T'))
      const from = Math.max(parsed, input.dayStartMillis)
      const to = Math.min(Number.isNaN(end) ? input.nowMillis : end, dayEnd, input.nowMillis)

      return total + Math.max(0, to - from) / 60_000
    }, 0)
  }
}

export const makePostMergeJob = Effect.fnUntraced(function* (input: {
  readonly config: QueueConfig
  readonly readMain: Effect.Effect<string>
  readonly commits: (input: { readonly from: string; readonly to: string }) => Effect.Effect<ReadonlyArray<string>>
  readonly changedFiles: (sha: string) => Effect.Effect<ReadonlyArray<string>>
  readonly commitTime: (sha: string) => Effect.Effect<number>
  readonly probe: (input: { readonly sha: string; readonly file: string }) => Effect.Effect<'red' | 'green' | 'unknown'>
  readonly revert: (input: PostMergeRevertInput) => Effect.Effect<PostMergeRevertResult>
  readonly log: (line: string) => Effect.Effect<void>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const store = yield* makeBaseStatusStore({ directory: input.config.state })
  const incidentsFile = path.join(input.config.state, 'post-merge.jsonl')
  const lastFile = path.join(input.config.state, 'post-merge-last-sha')
  const read = (file: string) => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
  const writeLast = (sha: string) =>
    fs.makeDirectory(input.config.state, { recursive: true }).pipe(
      Effect.flatMap(() => fs.writeFileString(lastFile, `${sha}\n`)),
      Effect.ignore,
    )
  const readIncidents = Effect.gen(function* () {
    const text = yield* read(incidentsFile)

    return Array.flatMap(lines(text), line => Option.toArray(decodeIncident(line)))
  })
  const appendIncident = (incident: PostMergeIncident) => fs.writeFileString(incidentsFile, `${JSON.stringify(incident)}\n`, { flag: 'a' }).pipe(Effect.ignore)

  const run = Effect.fn('post merge run')(function* () {
    const mode = input.config.postMerge.mode
    if (mode === 'off') return
    const main = (yield* input.readMain).trim()
    if (main === '') return
    const known = PostMergeRules.unitReds({
      knownReds: yield* read(path.join(input.config.fleet, 'known-reds.txt')),
      systemReds: yield* read(path.join(input.config.fleet, 'main-system', 'reds.txt')),
    })
    if (Option.isNone(known) || !known.value.complete) return
    const record = known.value
    if (!(record.sha === main || main.startsWith(record.sha) || record.sha.startsWith(main))) return
    if ((yield* read(lastFile)).trim() === record.sha) return
    const status = yield* store.read(record.sha)
    if (Option.isNone(status)) return
    const selection = PostMergeRules.selectScoped({
      reds: record.reds,
      systemReds: [],
      families: postMergeFamilies,
      inputs: new Map(Object.entries(status.value.inputs)),
    })
    if (Array.isReadonlyArrayEmpty(selection.selected)) {
      yield* writeLast(record.sha)
      return
    }
    const lastGreen = (yield* read(path.join(input.config.fleet, 'main-check', 'last-green'))).trim()
    const range = lastGreen === '' ? [] : yield* input.commits({ from: lastGreen, to: record.sha })
    const commits = range.length > 0 && range.at(-1) === record.sha ? range : []
    const nowMillis = yield* Clock.currentTimeMillis
    const at = LedgerFormat.time(nowMillis)
    const logLine = (text: string) => input.log(`=== ${at} ${text}`)
    if (Array.isReadonlyArrayEmpty(commits)) {
      yield* logLine(
        `post-merge (${mode}): ${record.sha.slice(0, 12)} red in [${selection.selected.map(group => group.file).join(' ')}] but no last-green range to bisect`,
      )
      yield* writeLast(record.sha)
      return
    }
    const existing = yield* readIncidents
    const owner = PostMergeRules.owner({ leads: input.config.leads, at: nowMillis })
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one scoped check group at a time, each confirms its own culprit
    for (const group of selection.selected) {
      const first = yield* PostMergeRules.firstBad({ commits, base: lastGreen, probe: sha => input.probe({ sha, file: group.file }) })
      if (Option.isNone(first)) {
        yield* logLine(`post-merge (${mode}): ${group.file} red on ${record.sha.slice(0, 12)} but its first bad revision is unknown; no revert`)
        continue
      }
      const culprit = first.value.sha
      const parent = first.value.parent
      const parentAnswer = yield* input.probe({ sha: parent, file: group.file })
      const culpritAnswer = yield* input.probe({ sha: culprit, file: group.file })
      if (parentAnswer !== 'green' || culpritAnswer !== 'red') {
        yield* logLine(
          `post-merge (${mode}): ${group.file} culprit ${culprit.slice(0, 12)} not confirmed (parent ${parent.slice(0, 12)} ${parentAnswer}, culprit ${culpritAnswer}); no revert`,
        )
        continue
      }
      const culpritAt = yield* input.commitTime(culprit)
      const detectionSeconds = Math.max(0, Math.floor(nowMillis / 1000) - culpritAt)
      const culpritFiles = yield* input.changedFiles(culprit)
      const later = yield* Effect.forEach(commits.slice(first.value.index + 1), sha => Effect.map(input.changedFiles(sha), files => ({ sha, files })))
      const blockers = PostMergeRules.revertBlockers({ culprit, culpritFiles, later })
      const base = {
        v: 1 as const,
        at,
        mode,
        main: record.sha,
        culprit,
        parent,
        files: culpritFiles,
        checks: [group.file],
        reds: group.reds,
        family: group.family,
        owner,
        escaped: true,
        detectionSeconds,
      }
      if (blockers.length > 0) {
        const blocked = blockers.join('; ')
        yield* logLine(`post-merge (${mode}): revert blocked for ${group.file}: ${blocked}; hold dispatch for ${group.file} inputs; owner ${owner}`)
        const incident: PostMergeIncident = {
          ...base,
          reverted: false,
          revertCommit: null,
          blocked,
          revertSeconds: null,
          revertedAt: null,
        }
        yield* appendIncident(incident)
        existing.push(incident)
        continue
      }
      if (mode === 'shadow') {
        yield* logLine(
          `post-merge (shadow): would revert ${culprit} on ${record.sha} for ${group.file} (${group.reds.join(', ')}); parent ${parent.slice(0, 12)} green; owner ${owner}; detection ${String(detectionSeconds)}s`,
        )
        const incident: PostMergeIncident = {
          ...base,
          reverted: false,
          revertCommit: null,
          blocked: null,
          revertSeconds: null,
          revertedAt: null,
        }
        yield* appendIncident(incident)
        existing.push(incident)
        continue
      }
      const today = new Date(nowMillis)
      const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0).getTime()
      const redMinutes = PostMergeRules.redMinutesOnDay({ incidents: existing, dayStartMillis: dayStart, nowMillis })
      if (redMinutes >= input.config.postMerge.maxRedMinutes) {
        const blocked = `red-tree minutes cap ${String(input.config.postMerge.maxRedMinutes)} reached (${redMinutes.toFixed(1)} today)`
        yield* logLine(`post-merge (revert): HALT for ${group.file}: ${blocked}; hold dispatch for ${group.file} inputs; owner ${owner}`)
        const incident: PostMergeIncident = {
          ...base,
          reverted: false,
          revertCommit: null,
          blocked,
          revertSeconds: null,
          revertedAt: null,
        }
        yield* appendIncident(incident)
        existing.push(incident)
        continue
      }
      const answer = yield* input.revert({ tip: record.sha, culprit, checks: [group.file], reds: group.reds, owner })
      if (!answer.ok) {
        yield* logLine(`post-merge (revert): revert blocked for ${group.file}: ${answer.reason}; hold dispatch for ${group.file} inputs; owner ${owner}`)
        const incident: PostMergeIncident = {
          ...base,
          reverted: false,
          revertCommit: null,
          blocked: answer.reason,
          revertSeconds: null,
          revertedAt: null,
        }
        yield* appendIncident(incident)
        existing.push(incident)
        continue
      }
      const revertedAt = LedgerFormat.time(yield* Clock.currentTimeMillis)
      yield* logLine(
        `post-merge (revert): reverted ${culprit} on ${record.sha} as ${answer.commit} for ${group.file} (${group.reds.join(', ')}); owner ${owner}; detection ${String(detectionSeconds)}s`,
      )
      const incident: PostMergeIncident = {
        ...base,
        reverted: true,
        revertCommit: answer.commit,
        blocked: null,
        revertSeconds: 0,
        revertedAt,
      }
      yield* appendIncident(incident)
      existing.push(incident)
    }
    yield* writeLast(record.sha)
  })

  return { run }
})
