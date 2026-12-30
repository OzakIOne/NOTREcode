import { Option, Schema } from 'effect'
import { SystemProject, type SystemProjectName } from './system-project.ts'

/**
 * The gate's system step plan (plan item 51): which of the system files a stack reaches run in its gate and which go to
 * the deferred run after the push (fix forward, as Chromium's CQ leaves its slow suites to the post-submit bots). The
 * always files run whatever the wall. The line's own changed system files come next, packed longest first onto the least
 * loaded of `lanes` vitest workers while each lane stays inside `wallSeconds` (2026-12-23, line 3151: 70 own files ran
 * 662 s with no wall and the queue cut the gate). The other reached files start when those have ended and get
 * `reachedSeconds`, or what is left of the wall when that is less: the ones an earlier gate saw red first, the latest gate
 * in front, then the cheapest, so one long file does not cost ten short ones (orchestrator, 2026-12-26). A reached file over
 * `maxFileSeconds` on its own is `slow` and a file that no longer fits is `over-wall`; both are named in the gate note.
 * The book is `<file>\t<millis>[,<millis>…]` lines, the last `kept` runs of each file, folded from the vitest JSON
 * report of each gate and of each run after a push.
 *
 * Prices are pessimistic (PR #36, 2026-12-18: 27 files planned at 300 s ran 432 s beside the unit and static steps and
 * timed the gate out three times per chunk): a file costs its slowest kept run, never only its last one (a quiet run
 * made it look cheap), times `contention` (the other steps share the host's cores), and a file no run has timed costs
 * the book's 75th percentile, not a flat guess, so it is deferred like any other file when it no longer fits.
 */

interface PlanInput {
  readonly files: ReadonlyArray<string>
  readonly always: ReadonlyArray<string>
  /** The system files the line itself changed: first to get a place inside the wall, and never too slow for one. */
  readonly own: ReadonlyArray<string>
  /** The milliseconds of each file's last kept runs, from the book. */
  readonly durations: ReadonlyMap<string, ReadonlyArray<number>>
  readonly wallSeconds: number
  /** The time of the files the line only reaches, inside `wallSeconds`. */
  readonly reachedSeconds: number
  readonly lanes: number
  readonly maxFileSeconds: number
  /** What a file the book does not name costs on its lane; the book's 75th percentile when absent. */
  readonly unknownSeconds?: number
  /** How much slower a file runs in the gate than alone: the unit and static steps share the host. */
  readonly contention: number
  /** The files each earlier gate refused a line for, the latest gate first. None when absent. */
  readonly redBefore?: ReadonlyArray<ReadonlyArray<string>>
  /** The quarantined files (`system-project.ts`): no gate and no run after the push takes them. None when absent. */
  readonly quarantined?: ReadonlySet<string>
}

const Results = Schema.Struct({
  projects: Schema.Struct({ unit: Schema.Struct({ files: Schema.Record(Schema.String, Schema.Struct({ duration: Schema.Number })) }) }),
})
const decodeResults = Schema.decodeUnknownOption(Schema.fromJsonString(Results))

/** The runs of each file the book keeps. */
const kept = 3
const fallbackUnknownSeconds = 60

interface Deferred {
  readonly file: string
  readonly seconds: number
  /** `acceptance`: the gate's `--project system` does not collect it, the run after the push starts its own project. */
  readonly why: 'slow' | 'over-wall' | 'acceptance'
  /** The line changed this file itself: the verdict names it as untested. */
  readonly own: boolean
}

interface Plan {
  /** The floor, then the reached files in the order they are to run. */
  readonly run: ReadonlyArray<string>
  /** The always and own files of `run`: the step runs them first and to completion. */
  readonly floor: ReadonlyArray<string>
  readonly deferred: ReadonlyArray<Deferred>
  /** Named in the note and left out of everything else. */
  readonly quarantined: ReadonlyArray<string>
  /** The predicted seconds: the floor's busiest lane, then the reached files'. */
  readonly wallSeconds: number
}

const VitestReport = Schema.fromJsonString(
  Schema.Struct({
    testResults: Schema.Array(Schema.Struct({ name: Schema.String, startTime: Schema.Number, endTime: Schema.Number })),
  }),
)
const decodeReport = Schema.decodeUnknownOption(VitestReport)

export class SystemPlan {
  /** A file's price in seconds before contention: its slowest kept run, undefined when the book never timed it. */
  static price(runs: ReadonlyArray<number> | undefined) {
    if (runs === undefined || runs.length === 0) return undefined
    return Math.max(...runs) / 1000
  }

  /**
   * `files` shortest first, for a rerun a deadline can stop (2026-12-23, line 3154: phone-lock, 97 s, ran first and left no
   * time for thread-model, 6 to 10 s). A file no run timed is priced as in a plan.
   */
  static shortestFirst(input: { readonly files: ReadonlyArray<string>; readonly durations: ReadonlyMap<string, ReadonlyArray<number>> }) {
    const unknown = SystemPlan.unknownPrice(input.durations)
    const seconds = (file: string) => SystemPlan.price(input.durations.get(file)) ?? unknown

    return input.files.toSorted((a, b) => seconds(a) - seconds(b))
  }

  /** Splits off the files whose recorded time is over `withinSeconds`. A file no run timed has no recorded time: it fits. */
  static fitting(input: {
    readonly files: ReadonlyArray<string>
    readonly durations: ReadonlyMap<string, ReadonlyArray<number>>
    readonly withinSeconds: number
  }) {
    const tooLong = input.files.flatMap(file => {
      const seconds = SystemPlan.price(input.durations.get(file))
      return seconds === undefined || seconds <= input.withinSeconds ? [] : [{ file, seconds: Math.ceil(seconds) }]
    })
    const long = new Set(tooLong.map(({ file }) => file))

    return { files: input.files.filter(file => !long.has(file)), tooLong }
  }

  /** The 75th percentile of the book's prices, what a file no run timed is priced at. */
  static unknownPrice(durations: ReadonlyMap<string, ReadonlyArray<number>>) {
    const prices = [...durations.values()].flatMap(runs => SystemPlan.price(runs) ?? []).sort((a, b) => a - b)
    if (prices.length === 0) return fallbackUnknownSeconds
    return prices[Math.min(prices.length - 1, Math.floor(prices.length * 0.75))] ?? fallbackUnknownSeconds
  }

  static plan(input: PlanInput): Plan {
    const unknown = input.unknownSeconds ?? SystemPlan.unknownPrice(input.durations)
    const lanes = () => {
      const loads = Array.from({ length: Math.max(1, input.lanes) }, () => 0)
      return {
        place: (seconds: number) => {
          const lane = loads.indexOf(Math.min(...loads))
          loads[lane] = (loads[lane] ?? 0) + seconds
        },
        fits: (seconds: number, limit: number) => Math.min(...loads) + seconds <= limit,
        busiest: () => Math.max(...loads),
      }
    }
    const first = lanes()
    const rest = lanes()
    const asked = [...new Set([...input.always, ...input.files])]
    const inProject = (name: SystemProjectName) => asked.filter(file => SystemProject.of(file, input.quarantined ?? new Set()) === name)
    const wanted = inProject('system')
    const always = new Set(input.always)
    const changed = new Set(input.own)
    const optional: Array<{ readonly file: string; readonly seconds: number; readonly timed: boolean; readonly own: boolean }> = []
    const deferred: Array<Deferred> = []
    for (const file of wanted) {
      const timed = SystemPlan.price(input.durations.get(file))
      const seconds = (timed ?? unknown) * input.contention
      if (always.has(file)) first.place(seconds)
      else optional.push({ file, seconds, timed: timed !== undefined, own: changed.has(file) })
    }
    for (const { file, seconds } of optional.filter(entry => entry.own).toSorted((a, b) => b.seconds - a.seconds)) {
      if (first.fits(seconds, input.wallSeconds)) first.place(seconds)
      else deferred.push({ file, seconds: Math.round(seconds), why: 'over-wall', own: true })
    }
    const redBefore = input.redBefore ?? []
    const redAt = (file: string) => {
      const gate = redBefore.findIndex(files => files.includes(file))
      return gate === -1 ? redBefore.length : gate
    }
    const limit = Math.min(input.reachedSeconds, input.wallSeconds - first.busiest())
    const reached = optional.filter(entry => !entry.own).toSorted((a, b) => redAt(a.file) - redAt(b.file) || a.seconds - b.seconds)
    for (const { file, seconds, timed } of reached) {
      if (timed && seconds > input.maxFileSeconds * input.contention) deferred.push({ file, seconds: Math.round(seconds), why: 'slow', own: false })
      else if (rest.fits(seconds, limit)) rest.place(seconds)
      else deferred.push({ file, seconds: Math.round(seconds), why: 'over-wall', own: false })
    }
    const left = new Set(deferred.map(entry => entry.file))
    for (const file of inProject('acceptance')) {
      const seconds = Math.round((SystemPlan.price(input.durations.get(file)) ?? unknown) * input.contention)
      deferred.push({ file, seconds, why: 'acceptance', own: changed.has(file) })
    }

    const floor = wanted.filter(file => !left.has(file) && (always.has(file) || changed.has(file)))
    const ordered = reached.map(entry => entry.file).filter(file => !left.has(file))

    return {
      run: [...floor, ...ordered],
      floor,
      deferred,
      quarantined: inProject('quarantine'),
      wallSeconds: Math.round(first.busiest() + rest.busiest()),
    }
  }

  /** The verdict's clause for the line's own files the wall left out: empty when it left none. */
  static untested(plan: Plan) {
    const own = plan.deferred.filter(entry => entry.own)
    if (own.length === 0) return ''

    return `untested ${String(own.length)} system file(s) this line changed, over the wall (LAND_SYSTEM_WALL) or in the acceptance project, listed for the deferred run after the push: ${own.map(entry => entry.file).join(', ')}`
  }

  /** What `land-git.sh` keeps for the run after the push (`system-deferred.ts`): the line's own files first. */
  static deferredList(plan: Plan) {
    return plan.deferred
      .toSorted((a, b) => Number(b.own) - Number(a.own))
      .map(entry => `${entry.own ? 'own' : 'reached'}\t${entry.file}\n`)
      .join('')
  }

  /** `file` as the repository names it: vitest reports a real path, and a lander's checkout can sit behind a symlink. */
  static relative(file: string, roots: ReadonlyArray<string>) {
    const root = roots.map(each => (each.endsWith('/') ? each : `${each}/`)).find(each => file.startsWith(each))

    return root === undefined ? file : file.slice(root.length)
  }

  /**
   * The book as the plan reads it: absolute names an older gate wrote become repository names, and a moved file keeps its
   * old path's runs until it has its own.
   */
  static named(input: {
    readonly durations: ReadonlyMap<string, ReadonlyArray<number>>
    readonly roots: ReadonlyArray<string>
    /** New path to old path. */
    readonly moved: ReadonlyMap<string, string>
  }) {
    const next = new Map<string, ReadonlyArray<number>>()
    for (const [file, runs] of input.durations) {
      const name = SystemPlan.relative(file, input.roots)
      next.set(name, [...(next.get(name) ?? []), ...runs].slice(-kept))
    }
    for (const [file, old] of input.moved) {
      const runs = next.get(old)
      if (runs !== undefined && !next.has(file)) next.set(file, runs)
    }

    return next
  }

  /** The gate note: empty when every file runs. */
  static note(plan: Plan) {
    const quarantined = plan.quarantined.length === 0 ? '' : `; quarantined, not run: ${plan.quarantined.join(', ')}`
    if (plan.deferred.length === 0) return quarantined
    const named = (why: Deferred['why']) =>
      plan.deferred
        .filter(entry => entry.why === why)
        .map(entry => `${entry.file} (${String(entry.seconds)} s)`)
        .join(', ')
    const parts = [
      named('slow') === '' ? '' : `slow: ${named('slow')}`,
      named('over-wall') === '' ? '' : `over the wall: ${named('over-wall')}`,
      named('acceptance') === '' ? '' : `acceptance project: ${named('acceptance')}`,
    ]

    return `; system ${String(plan.run.length)} files in ~${String(plan.wallSeconds)} s, ${String(plan.deferred.length)} left for the deferred run after the push, ${parts.filter(part => part !== '').join('; ')}${quarantined}`
  }

  /** The recorded seconds of every unit file in Vitest's results cache, as the lander keeps it beside the test map. */
  static unitSeconds(results: string): ReadonlyMap<string, number> {
    const files = Option.getOrUndefined(decodeResults(results))?.projects.unit.files ?? {}

    return new Map(Object.entries(files).map(([file, entry]) => [file, entry.duration / 1000]))
  }

  static readDurations(text: string) {
    const durations = new Map<string, ReadonlyArray<number>>()
    for (const line of text.split('\n')) {
      const [file = '', millis = ''] = line.split('\t')
      const runs = millis
        .split(',')
        .filter(value => value !== '')
        .map(Number)
        .filter(value => Number.isFinite(value) && value >= 0)
      if (file !== '' && runs.length > 0) durations.set(file, runs.slice(-kept))
    }

    return durations
  }

  static writeDurations(durations: ReadonlyMap<string, ReadonlyArray<number>>) {
    return [...durations].map(([file, runs]) => `${file}\t${runs.map(millis => String(Math.round(millis))).join(',')}\n`).join('')
  }

  /** The book with one gate's report folded in: files named relative to `roots`; a report that does not decode changes nothing. */
  static record(input: { readonly durations: ReadonlyMap<string, ReadonlyArray<number>>; readonly results: string; readonly roots: ReadonlyArray<string> }) {
    const next = new Map(input.durations)
    const report = decodeReport(input.results)
    if (Option.isNone(report)) return next
    for (const result of report.value.testResults) {
      const file = SystemPlan.relative(result.name, input.roots)
      if (result.endTime >= result.startTime) next.set(file, [...(next.get(file) ?? []), result.endTime - result.startTime].slice(-kept))
    }

    return next
  }
}
