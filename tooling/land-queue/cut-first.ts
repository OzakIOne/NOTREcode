import { Option, Schema } from 'effect'

/**
 * The first round of a main-check: before the whole unit project, the tests the changes since the last checked commit
 * reach, best first and within a budget. A landing gate runs that list for its own line and cuts it at its budget; here
 * it is read once for every landing together, so what the gates cut runs minutes after the push. It only orders the work:
 * without an answer from the selector, the whole project runs as before.
 */

const Answer = Schema.Struct({
  _tag: Schema.Literal('Selected'),
  files: Schema.Array(Schema.String),
  /** Per test file, up to three rules with the changed path that reached it; the files over the budget included. */
  why: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
})

export type CutSelection = typeof Answer.Type

/** Vitest's results cache, as the lander keeps it beside the test map. */
const Results = Schema.Struct({
  projects: Schema.Struct({ unit: Schema.Struct({ files: Schema.Record(Schema.String, Schema.Struct({ duration: Schema.Number })) }) }),
})
const decodeResults = Schema.decodeUnknownOption(Schema.fromJsonString(Results))
/** What the selector counts for a file too: its recorded time (3 s without one) and 1 s to start it. */
const unknownSeconds = 3
const overheadSeconds = 1

const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(Answer))
const mark = 'SELECTED '

/** One commit of main's first-parent line. */
interface Landing {
  readonly sha: string
  readonly title: string
  readonly paths: ReadonlySet<string>
}

export class CutFirst {
  static readonly mark = mark
  /** The recorded seconds of every unit file in Vitest's results cache. */
  static unitSeconds(results: string): ReadonlyMap<string, number> {
    const files = Option.getOrUndefined(decodeResults(results))?.projects.unit.files ?? {}

    return new Map(Object.entries(files).map(([file, entry]) => [file, entry.duration / 1000]))
  }
  /** The arguments of `git` that `landings` reads, newest first. */
  static readonly logArgs = ['log', '--first-parent', '-m', '--no-renames', '--name-only', '--format=%x00%H%x09%s']

  /** The selector's answer in a lander's output; undefined when it has none or says the whole project. */
  static selection(stdout: string): CutSelection | undefined {
    const line = stdout.split('\n').find(text => text.startsWith(mark))
    return line === undefined ? undefined : Option.getOrUndefined(decodeAnswer(line.slice(mark.length)))
  }

  /** Whether the tree was prepared and the selector asked, whatever it answered. */
  static ready(stdout: string): boolean {
    return stdout.split('\n').some(text => text.startsWith(mark))
  }

  /** The files a gate cut that fit in the round's `seconds`, in their order, and what they leave of it to the selector. */
  static within(input: { readonly cut: ReadonlyArray<string>; readonly results: string; readonly seconds: number }) {
    const recorded = Option.getOrUndefined(decodeResults(input.results))?.projects.unit.files ?? {}
    const files = new Array<string>()
    let left = input.seconds
    for (const file of new Set(input.cut)) {
      const duration = recorded[file]?.duration
      const cost = (duration === undefined ? unknownSeconds : duration / 1000) + overheadSeconds
      if (cost > left) continue
      files.push(file)
      left -= cost
    }

    return { files, left: Math.floor(left) }
  }

  static landings(log: string): ReadonlyArray<Landing> {
    return log
      .split('\0')
      .slice(1)
      .map(block => {
        const [head = '', ...paths] = block.split('\n').filter(line => line !== '')
        const [sha = '', title = ''] = head.split('\t')

        return { sha, title, paths: new Set(paths) }
      })
  }

  /**
   * The landing a red most likely came from: the one that touched the most of the changed paths its test was picked for,
   * the test itself included; the newest of equals. Undefined when none touched any.
   */
  static likely(input: { readonly file: string; readonly why: CutSelection['why']; readonly landings: ReadonlyArray<Landing> }): Landing | undefined {
    const reasons = (input.why?.[input.file] ?? []).map(reason => reason.split(/[\s,']+/u))
    const score = (landing: Landing) => reasons.filter(words => words.some(word => landing.paths.has(word))).length + (landing.paths.has(input.file) ? 1 : 0)
    let best: { readonly landing: Landing; readonly score: number } | undefined
    for (const landing of input.landings) {
      const found = score(landing)
      if (found > (best?.score ?? 0)) best = { landing, score: found }
    }

    return best?.landing
  }
}
