import { runtimeInfo } from '@maocode/runtime'
import { presentation } from '@maocode/cli-plugin/presentation'
import { Clock, Config, Effect, Option, Schema } from 'effect'
import type { Caller } from '../caller.ts'
import { withCaller } from '../caller.ts'
import { contextVariables } from '../context-env.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { CliSettings } from '../settings.ts'
import { StatusItemText } from '@maocode/runtime-contracts/status-items'
import { TextKit } from '@maocode/runtime-contracts/text'

/** The `MAO_*` variables a turn exported into this shell, so `mao status` inside an agent's command says where it is. */
const contextFromEnvironment = Effect.forEach(contextVariables, name =>
  Config.option(Config.String(name)).pipe(
    Effect.map(value => [name, Option.getOrUndefined(value)] as const),
    Effect.orElseSucceed(() => [name, undefined] as const),
  ),
)

/**
 * What `plugins.load` actually switches off. The setting names the plugin *files*; the builtins are loaded whatever it
 * says, so a bare `off` next to forty builtin ids read as "plugins are disabled" and contradicted itself.
 */
const loadValue = (load: string) =>
  load === 'off' ? 'off: no plugin files load' : load === 'once' ? 'once: plugin files load at boot' : 'watch: plugin files reload as you edit them'

/** The approval mode as the person it applies to reads it: what waits for them, and what does not. */
const approvalValue = (mode: string) =>
  mode === 'ask' ? 'ask: a change waits for you' : mode === 'auto-edit' ? 'auto-edit: file edits run, commands wait for you' : `${mode}: nothing asks`

/**
 * The model a turn would use, and what answers: a test fallback (the offline demo a harness loads) is a real answer, so
 * a screen that called it "nothing answers yet" contradicted the `mao -p` in the next terminal; with no account and no
 * fallback there is no model at all. The verdict above names the one command that changes it.
 */
const modelValue = (model: ModelState | null) => {
  if (model === null) return null
  if (model.id !== null) return model.usable ? model.id : model.fallback ? `${model.id} — the offline demo answers` : `${model.id} — nothing answers yet`
  // A subscription is not a model: `recommended` names a model and stays `null` while Codex answers through its CLI.
  return model.answering.length > 0 ? model.answering.join('; ') : 'none — nothing answers yet'
}

/** The same fact as `--json` carries it, unchanged since before the block was redesigned: the id, and the next step. */
const modelJson = (model: ModelState | null) =>
  model === null ? null : model.usable ? (model.id ?? model.answering.join('; ')) : `${model.id ?? 'none'} (nothing answers yet: mao setup)`

/** `~/x` for a path under the user's home, so the block fits a narrow terminal and reads like the shell beside it. */
const tildify = (value: string, home: string | undefined) => {
  if (home === undefined || home === '') return value
  if (value === home) return '~'
  const prefix = home.endsWith('/') ? home : `${home}/`
  return value.startsWith(prefix) ? `~/${value.slice(prefix.length)}` : value
}

/**
 * What the inbox badge counts (`inbox.counts`): the two numbers the Activity block prints, read by operation id with a
 * Schema of the CLI's own, so a status screen never names the inbox plugin's contract and an inbox nobody loads costs
 * one failed call of nothing.
 */
const InboxCounts = Schema.Struct({ unread: Schema.Int, needsYou: Schema.Int })
type InboxCounts = typeof InboxCounts.Type

/**
 * What `models.recommend` answers, in the facts the verdict and the model row read: read by id, like the inbox.
 * `fallback` says the recommended id is a demo that answers without an account, which is what a fresh install has.
 */
const Recommendation = Schema.Struct({
  recommended: Schema.NullOr(Schema.String),
  usable: Schema.Boolean,
  fallback: Schema.Boolean,
  /** One sentence per signed-in subscription that answers through its CLI (`codex-default (codex) answers via the Codex CLI`). */
  answering: Schema.optionalKey(Schema.Array(Schema.String)),
})

/**
 * What `onboarding.status` answers in the one fact the verdict reads: whether a required step is still `todo`. A step
 * marked optional never blocks setup (`mao setup`, `plugins/plugin-manager/src/manager.ts`), so it never makes the
 * verdict say setup again.
 */
const OnboardingBlocking = Schema.Struct({
  steps: Schema.Array(Schema.Struct({ status: Schema.String, optional: Schema.Boolean })),
})

/** What a turn can reach: the id, whether a provider answers it, and whether a fallback answers instead. */
interface ModelState {
  /** `null`: no account and no test fallback, so no model is named at all. */
  readonly id: string | null
  readonly usable: boolean
  readonly fallback: boolean
  /** The subscriptions that answer a turn, in `models.recommend`'s words: empty unless one is signed in and loaded. */
  readonly answering: ReadonlyArray<string>
}

/**
 * The one line a person reads first: what this installation can do right now, and the single command that changes it
 * when it cannot. Everything below is detail for whoever wants it; a screen nobody has to scroll starts here.
 *
 * An unusable model means two different things, and the command that fixes each is not the same one: with a required
 * setup step still waiting, setup is what the person owes; once none does, they picked a model nobody can answer through,
 * and `mao setup` would only offer to pick another one. `blocking` is `null` when onboarding is not readable here (its
 * plugin is off, or the server does not serve it): a line that cannot tell the two apart keeps the older one.
 *
 * A fallback is a real answer, not "needs setup": the guided run finishes with no account, the model is picked, and the
 * demo replies to a prompt (QA 2026-12-01: `mao setup` reported `"complete": true` while the first line said `! needs
 * setup — run mao setup to pick a model`, a loop for the one reader who just walked it, and a `mao -p` in the next
 * terminal contradicted the row). What is missing once setup is done is the account.
 */
const verdictLine = (options: {
  readonly model: ModelState | null
  readonly blocking: number | null
  readonly untrusted: boolean
  readonly color: boolean
}) => {
  const label = (role: 'ok' | 'warning', word: string) => presentation.statusLabel(role, { color: options.color, word })
  if (options.model !== null && !options.model.usable) {
    // No model at all: connecting one is the owed step, whatever else setup still asks.
    if (options.model.id === null) return `${label('warning', 'needs an account')} — nothing answers yet: run mao accounts adopt, or mao setup to add one`
    if (options.blocking === 0)
      return options.model.fallback
        ? `${label('warning', 'needs an account')} — the offline demo answers; run mao accounts adopt to add one, or mao setup to pick another`
        : `${label('warning', 'needs an account')} — the model ${options.model.id} has no account: run mao accounts adopt, or mao setup to pick another`
    return `${label('warning', 'needs setup')} — run mao setup to pick a model`
  }
  if (options.untrusted) return `${label('warning', 'needs you')} — run mao trust to load this project`
  return label('ok', 'ready')
}

/**
 * What `mao status` says a turn can reach, as one namespace the test reads: the model row, its `--json` twin and the
 * verdict share one `ModelState`, so a rendering cannot disagree with the data it prints.
 */
export class StatusModel {
  static readonly value = modelValue
  static readonly json = modelJson
  static readonly verdict = verdictLine
}

/** What a project's trust state means for a reader: the word, and the plugin's own sentence when something is due. */
const trustValue = (trust: { readonly status: string; readonly hint: string | null }) =>
  trust.status === 'trusted' ? 'trusted' : `${trust.status} — ${trust.hint ?? 'run mao trust'}`

/**
 * Names in columns across the terminal's cells, filled down each column: the wall of forty-five ids becomes a block a
 * person scans. Cells, never characters, so a wide name keeps its alignment.
 */
const columns = (names: ReadonlyArray<string>, width: number, indent: string) => {
  if (names.length === 0) return []
  const cell = Math.max(...names.map(name => presentation.cellWidth(name))) + 2
  const perRow = Math.max(1, Math.floor((width - indent.length) / cell))
  const rows = Math.ceil(names.length / perRow)
  const lines: Array<string> = []
  for (let row = 0; row < rows; row += 1) {
    const cells: Array<string> = []
    for (let column = 0; column < perRow; column += 1) {
      const name = names[column * rows + row]
      if (name !== undefined) cells.push(name)
    }
    lines.push(
      `${indent}${cells.map((name, index) => (index === cells.length - 1 ? name : `${name}${' '.repeat(cell - presentation.cellWidth(name))}`)).join('')}`,
    )
  }
  return lines
}

/**
 * The states where a run still occupies this machine: working, queued, or waiting on a person (`waitingApproval`,
 * `paused`) or on an event (`waiting`). The finished ones are history, not work.
 */
const occupiedRunStates = ['queued', 'running', 'waiting', 'waitingApproval', 'paused'] as const

/** A run as the section reads it (`runs.list`): the thread it belongs to, what it does, and when it last moved. */
const RunRow = Schema.Struct({
  runId: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  kind: Schema.String,
  state: Schema.String,
  updatedAt: Schema.Number,
})
type RunRow = typeof RunRow.Type

/** A managed process as the section reads it (`processes.list`): the supervisor's own table, never the OS one. */
const ProcessRow = Schema.Struct({ name: Schema.String, status: Schema.String, startedAt: Schema.Number })
type ProcessRow = typeof ProcessRow.Type

/** What keeps this machine awake (`keepAwake.status`): the inhibitor it holds, and the work holding it. */
const KeepAwakeRow = Schema.Struct({
  inhibited: Schema.Boolean,
  inhibitor: Schema.String,
  holders: Schema.Array(Schema.Struct({ label: Schema.String, since: Schema.Number })),
})
type KeepAwakeRow = typeof KeepAwakeRow.Type

/** What the installation no longer needs (`leftovers.list`), counted: the full list is `mao leftovers`. */
const LeftoversRow = Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) })
type LeftoversRow = typeof LeftoversRow.Type

/** What runs here, as the block prints it and as `--json` carries it: `null` for a read whose plugin is not served. */
interface RunningHere {
  readonly runs: ReadonlyArray<RunRow> | null
  readonly processes: ReadonlyArray<ProcessRow> | null
  readonly keepAwake: KeepAwakeRow | null
  readonly leftovers: LeftoversRow | null
}

/**
 * One read of the `Running here` block, by operation id, kept two ways: `output` is what the operation answered — what
 * `--json` prints, so a script gets the source's own shape — and `decoded` is the few fields this screen reads.
 */
interface ReadAnswer<A> {
  readonly output: Schema.Json
  readonly decoded: A
}

/**
 * One read of the `Running here` block, by operation id: the plugin behind it may be off, and the server `--remote`
 * describes may not serve it at all. A status line is never worth failing the command for, so an unserved or
 * undecodable answer reads as `null` and the block leaves that line out.
 */
const readRunning = <A>(
  caller: Caller,
  id: string,
  input: Schema.Json,
  schema: Schema.Codec<A, Schema.Json, never, never>,
): Effect.Effect<ReadAnswer<A> | null> =>
  caller.invokeEncoded(id, input).pipe(
    Effect.flatMap(output =>
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)(output), raw =>
        Effect.map(Schema.decodeUnknownEffect(schema)(raw), decoded => ({ output: raw, decoded })),
      ),
    ),
    Effect.orElseSucceed(() => null),
  )

/**
 * The run state in the words of the person reading it: what it is doing, and whom it waits for. The plugin's own words
 * (`waitingApproval` twice in a row, say) are what `--json` carries.
 */
const stateLine = (state: string) => {
  switch (state) {
    case 'waitingApproval':
      return 'waiting for you'
    case 'paused':
      return 'paused by you'
    case 'waiting':
      return 'waiting on an event'
    case 'queued':
      return 'queued'
    default:
      // `running`, and any state a plugin adds later: its own word beats one this block would have to guess.
      return state
  }
}

/**
 * What needs a person first, so a thread with a parked run and a working one reads as the parked one. A state this
 * block does not know sorts last: it is mentioned, without claiming to know what it needs.
 */
const priority = (state: string) => {
  switch (state) {
    case 'waitingApproval':
      return 0
    case 'paused':
      return 1
    case 'waiting':
      return 2
    case 'running':
      return 3
    case 'queued':
      return 4
    default:
      return 5
  }
}

/**
 * One row per thread: what it is doing now, and how to attach to it. A run that names no thread (an automation, a
 * schedule) gets its own row, and a thread with several runs shows the one that needs a person, with the rest counted.
 */
const runLines = (runs: ReadonlyArray<RunRow>, now: number) => {
  const bySubject = new Map<string, { readonly label: string; readonly hint: string; readonly runs: Array<RunRow> }>()
  for (const run of runs) {
    const short = (run.threadId ?? run.runId).slice(0, 8)
    const key = run.threadId ?? run.runId
    const known = bySubject.get(key)
    if (known === undefined) {
      bySubject.set(key, {
        label: run.threadId === null ? `run ${short}` : `thread ${short}`,
        hint: run.threadId === null ? `mao runs show ${short}` : `mao chat ${short} --follow`,
        runs: [run],
      })
    } else known.runs.push(run)
  }
  return [...bySubject.values()].map(entry => {
    const [first] = [...entry.runs].sort((left, right) => priority(left.state) - priority(right.state))
    const more = entry.runs.length > 1 ? ` (+${entry.runs.length - 1} more)` : ''
    return `  ${entry.label} ${stateLine(first?.state ?? '')}${more} · ${TextKit.age({ now, at: first?.updatedAt, style: 'detail' })} · ${entry.hint}`
  })
}

/** A thread another installation holds, as the Elsewhere block prints it: the fields a row reads, nothing more. */
const ElsewhereThread = Schema.Struct({
  owner: Schema.String,
  threadId: Schema.String,
  title: Schema.NullOr(Schema.String),
  state: Schema.NullOr(Schema.String),
})
type ElsewhereThread = typeof ElsewhereThread.Type

/**
 * What one check found about one place (`probes`), in the fields a row prints: the state, and the fix it carried. A
 * refusal, a host that did not answer and a check that stopped early are different answers, and none of them is `idle`.
 */
const ProbeAnswer = Schema.Struct({ state: Schema.String, hint: Schema.optionalKey(Schema.NullOr(Schema.String)) })
type ProbeAnswer = typeof ProbeAnswer.Type

/**
 * What runs elsewhere, and where it could run (`runs.elsewhere`), in the fields this block prints: read by operation
 * id, so a status screen names no plugin's contract (`--json` prints the operation's own answer). One field per source,
 * each `null` when that source does not answer — never that nothing runs there.
 */
const ElsewhereReport = Schema.Struct({
  /** The servers this installation pairs, by name: never their address or their token reference. */
  servers: Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.String }))),
  /** The machines this installation may coordinate, and how each is reached here. */
  machines: Schema.NullOr(Schema.Array(Schema.Struct({ peerId: Schema.String, kind: Schema.String }))),
  /** Connected fleet workers: the slots each holds, and whether it is being released. */
  workers: Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.String, slots: Schema.Number, outstanding: Schema.Number, draining: Schema.Boolean }))),
  // Threads other installations hold, which this block only distinguishes from "not checked": `runs` is `null` until
  // something is asked, and `shared`/`team` are the caches a probe would read. Only the fields a row prints are decoded,
  // so a cache that grows a field keeps printing here.
  shared: Schema.NullOr(Schema.Array(ElsewhereThread)),
  team: Schema.NullOr(Schema.Array(ElsewhereThread)),
  /** What a probe found running elsewhere: `null` until one asks, which is not the same answer as an empty list. */
  runs: Schema.NullOr(Schema.Array(ElsewhereThread)),
  /**
   * What one check found, keyed by the `server:<name>`, `machine:<peerId>`, `shared:<owner>:<id>` and
   * `team:<owner>:<id>` place it is about — the ids `elsewherePlaces` builds on the plugin side. Absent while nothing
   * was checked.
   */
  probes: Schema.optionalKey(Schema.Record(Schema.String, ProbeAnswer)),
  /** A peer that did not answer, with what to check: empty while nothing was probed. */
  unreachable: Schema.Array(Schema.Struct({ name: Schema.String, reason: Schema.String })),
})
type ElsewhereReport = typeof ElsewhereReport.Type

/**
 * What a check found about a place, in the words a person reads: `running` and `idle` are answers, and every other state
 * says why there is none, with the hint it carried — a place nothing answered is not an idle one. A state this screen
 * does not know keeps its own word: better an unfamiliar one than a guess about someone's machine.
 */
const probeWord = (probe: ProbeAnswer) => {
  const hint = probe.hint ?? null
  switch (probe.state) {
    case 'running':
    case 'idle':
      return probe.state
    case 'refused':
      return hint === null ? 'refused to answer' : `refused: ${hint}`
    case 'unreachable':
      return hint === null ? 'unreachable' : `unreachable: ${hint}`
    case 'pending':
      return hint === null ? 'not checked yet' : `not checked yet: ${hint}`
    default:
      return hint === null ? probe.state : `${probe.state}: ${hint}`
  }
}

/**
 * What the Activity block says when this machine is idle and no probe asked: it keeps "nothing runs here" meaning
 * exactly here, and names the check nobody ran instead of implying a quiet world.
 */
const notChecked = 'nothing runs here · elsewhere not checked (mao servers list, mao harness peers)'

/**
 * One row per thread a check found running: its title (or its id when nobody titled it), what it does, whose it is, and
 * the command that lists the rest. A state this block does not know keeps the plugin's own word.
 */
const liveRow = (row: ElsewhereThread) => `  live “${row.title ?? row.threadId}” ${stateLine(row.state ?? 'unknown')} · ${row.owner} · mao threads remote list`

/**
 * How the live check ended, when the rows do not already say it: an installation whose `runs.elsewhere` takes `probe`
 * and answers from its own data reports no scan at all, which is neither "nothing runs there" nor a failure — and a
 * probe that reached every peer and found nothing to report says exactly that. `null` once the rows are the answer,
 * which they are as soon as one place reported running or a refusal: "nobody reported work" would contradict a row.
 */
const probeOutcome = (report: ElsewhereReport) => {
  if (report.runs === null) return '  probe unavailable: no live scan (mao ops describe runs.elsewhere)'
  const states = Object.values(report.probes ?? {}).map(probe => probe.state)
  // A place that answered `running`, or a thread a check found, is one of the rows above: saying nobody reported work
  // would contradict it.
  if (states.includes('running') || report.runs.length > 0) return null
  // A place that refused, stayed silent or was never reached is a row too, with its own hint: its silence is that
  // place's answer, not a quiet world.
  if (states.some(state => state !== 'idle')) return null
  return '  no active runs reported elsewhere'
}

/**
 * One line per place that could hold work, each naming the command that lists the rest of it: what `runs.elsewhere`
 * reports as names, counts and thread titles. A place this installation names is not a claim that anything runs there —
 * that is the `runs` field, which stays `null` until something is asked, so an unprobed block closes by saying what it
 * did not check and how to ask. When a check ran, a row says what that place answered: `running` and `idle` are answers,
 * and a refusal, an unanswered host or a check that stopped early carries the hint that unblocks it.
 */
const elsewhereLines = (report: ElsewhereReport, probed: boolean) => {
  const probes = report.probes ?? {}
  /** What the check said about one place, or `null` when it answered for no such place. */
  const answerOf = (id: string) => {
    const probe = probes[id]
    return probe === undefined ? null : probeWord(probe)
  }
  /** The same answer as the tail of a row, which prints without one when nothing checked that place. */
  const word = (id: string) => {
    const answer = answerOf(id)
    return answer === null ? '' : ` ${answer}`
  }
  /** The thread row's own state, unless a check answered for it: a fresh answer beats the cache's last one. */
  const threadWord = (id: string, state: string | null) => answerOf(id) ?? stateLine(state ?? 'unknown')
  const machines = report.machines ?? []
  const places = [
    ...(report.servers ?? []).map(server => `  server ${server.name}${word(`server:${server.name}`)} · mao servers list`),
    ...machines.map(machine => `  machine ${machine.peerId} (${machine.kind})${word(`machine:${machine.peerId}`)} · mao harness peers`),
    ...(report.workers ?? []).map(
      worker =>
        `  worker ${worker.id} ${TextKit.plural({ count: worker.slots, one: 'slot' })}, ${worker.outstanding} outstanding${worker.draining ? ', draining' : ''} · mao fleet workers`,
    ),
    // A peer that did not answer is a reason and its fix, never a row that claims that peer holds nothing — and never a
    // second row for a machine already listed, whose own check said why.
    ...report.unreachable
      .filter(peer => !machines.some(machine => machine.peerId === peer.name))
      .map(peer => `  unreachable ${peer.name}: ${peer.reason} · mao harness peers`),
    ...(report.shared ?? []).map(
      row => `  shared “${row.title ?? row.threadId}” ${threadWord(`shared:${row.owner}:${row.threadId}`, row.state)} · ${row.owner} · mao threads remote list`,
    ),
    ...(report.team ?? []).map(
      row => `  team “${row.title ?? row.threadId}” ${threadWord(`team:${row.owner}:${row.threadId}`, row.state)} · ${row.owner} · mao team feed`,
    ),
    ...(report.runs ?? []).map(liveRow),
  ]
  // Nothing to list and nothing was asked: the idle line already named the check nobody ran, so an empty section adds
  // nothing. Nothing to list *after* asking is an answer, and it prints.
  if (!probed && places.length === 0) return []
  const closing = probed ? probeOutcome(report) : '  not probed: cached places only · mao status --probe'
  return closing === null ? places : [...places, closing]
}

/**
 * One screen a person can read in a glance: a verdict first — can a turn answer, and if not the one command that fixes
 * it — then `Installation` (paths shortened with `~`, the builtins counted, what the plugin setting switches off),
 * `Model & approvals`, `Activity` (what runs on this machine, or one line saying that nothing does) and `Elsewhere`
 * (the servers, machines, workers and threads this installation knows, one row each, and what the live check answered
 * when `--probe` asked for one). `--verbose` adds the diagnosis a bug report needs (the database file, the boot time,
 * the builtin names in columns); `--json` is the same reading as data, unchanged.
 *
 * `probe` is the only thing this screen ever asks a peer for: the default call sends no input, so printing a status
 * costs no scan, and the `Elsewhere` block says "not probed" rather than dressing a cached read up as a live answer.
 *
 * With `--remote` it describes the running server instead (its mode, its boot time, the participant its token runs
 * as); the `MAO_*` variables stay this shell's, because they say where this command ran.
 */
export const runStatus = (target: RemoteTarget, probe: boolean) =>
  // Only the config capability: the `Elsewhere` block names the servers this installation pairs, and that setting is
  // what `mao servers list` already reads this way. Everything else a status line shows comes from the runtime.
  withCaller(target, { capabilities: ['config'] }, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const info = yield* caller.invoke(runtimeInfo, {})
      const { builtin } = info.plugins
      const context = (yield* contextFromEnvironment).filter(([, value]) => value !== undefined)
      // Everything this screen reads of a plugin, by operation id, so a plugin this installation leaves off costs one
      // failed call of nothing — and, from the same local reads, where else work could be. The inbox is one of them: its
      // plugin may be off, and a fresh installation has nothing in it.
      const [inbox, recommendation, onboarding, runs, processes, keepAwake, leftovers, elsewhere, statusItems] = yield* Effect.all(
        [
          readRunning(caller, 'inbox.counts', {}, InboxCounts),
          readRunning(caller, 'models.recommend', {}, Recommendation),
          // The verdict reads this one to tell "setup is not finished" from "the model chosen has no account".
          readRunning(caller, 'onboarding.status', {}, OnboardingBlocking),
          readRunning(caller, 'runs.list', { states: occupiedRunStates }, Schema.Array(RunRow)),
          readRunning(caller, 'processes.list', {}, Schema.Array(ProcessRow)),
          readRunning(caller, 'keepAwake.status', {}, KeepAwakeRow),
          readRunning(caller, 'leftovers.list', {}, LeftoversRow),
          // `{}` unless `--probe` asked: a status screen that always scanned would make every read wait on a peer.
          readRunning(caller, 'runs.elsewhere', probe ? { probe: true } : {}, ElsewhereReport),
          // The plugins' status items (`StatusItem`), in the words the web status bar and the TUI status line draw; a
          // runtime without the layout plugin serves none (`null` in `--json`).
          readRunning(caller, 'ui.statusItems', {}, Schema.Array(StatusItemText)),
        ],
        { concurrency: 'unbounded' },
      )
      // The recommendation is the id a turn would call; the row says itself whether anything answers.
      const model: ModelState | null =
        recommendation === null
          ? null
          : {
              id: recommendation.decoded.recommended,
              usable: recommendation.decoded.usable,
              fallback: recommendation.decoded.fallback,
              answering: recommendation.decoded.answering ?? [],
            }
      // The steps setup still owes a required answer for; `null` when onboarding answered nothing.
      const blocking = onboarding === null ? null : onboarding.decoded.steps.filter(step => !step.optional && step.status === 'todo').length
      const now = yield* Clock.currentTimeMillis
      // `runtime.info` names `local`/`server`/`worker` a `profile`; this command may not, because `mao profiles` owns
      // that word for the settings profile, and `mao status --json | jq .profile` read `local` as the answer to
      // "which profile am I on". The mode is the mode; the profile is `mao profiles list`.
      const { profile: mode, ...runtime } = info
      const running: RunningHere = {
        runs: runs?.decoded ?? null,
        processes: processes === null ? null : processes.decoded.filter(process => process.status === 'running'),
        // An inhibitor nobody holds, and a ledger with nothing to remove, are the normal case: neither is worth a line.
        keepAwake: keepAwake === null || keepAwake.decoded.holders.length === 0 ? null : keepAwake.decoded,
        leftovers: leftovers === null || leftovers.decoded.items.length === 0 ? null : leftovers.decoded,
      }
      // The inbox and the elsewhere report are printed as their operations answered them: the block reads two fields of
      // each, and `--json` claims to be the same reading as data, so it carries the source's answer, not the two fields.
      yield* render(
        {
          ...runtime,
          mode,
          inbox: inbox?.output ?? null,
          model: modelJson(model),
          running,
          elsewhere: elsewhere?.output ?? null,
          statusItems: statusItems?.decoded ?? null,
        },
        Effect.gen(function* () {
          const settings = yield* CliSettings
          // A terminal that reports no columns (`0`, or nothing measured one) gets the width these screens are drawn at.
          const width = settings.width === undefined || settings.width <= 0 ? 80 : settings.width
          const userHome = Option.getOrUndefined(yield* Config.option(Config.String('HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>())))
          const short = (value: string) => tildify(value, userHome)
          // One column for every block of the screen, so `home` and `model` start their values in the same cell.
          const column = presentation.cellWidth('approvals')
          const block = (entries: ReadonlyArray<{ readonly key: string; readonly value: string | null }>) =>
            presentation.keyValues(entries, { width, indent: '  ', column })
          const print = (lines: ReadonlyArray<string>) => Effect.forEach(lines, line => out.line(line), { discard: true })

          // What a person needs first: can a turn answer, and if not, the one command that changes that.
          yield* out.line(verdictLine({ model, blocking, untrusted: info.trust !== null && info.trust.status !== 'trusted', color: settings.color }))

          yield* out.line('')
          yield* out.line('Installation')
          yield* print(
            block([
              // Which runtime answered: this shell's own, or the server a `--remote` call reached.
              { key: 'mode', value: mode },
              { key: 'home', value: short(info.home) },
              { key: 'project', value: info.project === null ? null : short(info.project) },
              { key: 'who', value: `${info.participant.id} (${info.participant.kind})` },
              { key: 'plugins', value: loadValue(info.plugins.load) },
              // The count, always: the names are `--verbose`'s business, and forty-five of them on one line is a wall.
              { key: 'builtins', value: `${builtin.length}${settings.verbose ? '' : ' (--verbose lists them)'}` },
              { key: 'trust', value: info.trust === null ? null : trustValue(info.trust) },
              { key: 'server', value: info.server === null ? null : info.server.url },
              // Implementation detail of this installation, for whoever is diagnosing it.
              { key: 'sqlite', value: settings.verbose ? short(info.sqlite) : null },
              { key: 'boot', value: settings.verbose && info.bootMillis !== null ? `${info.bootMillis} ms` : null },
            ]),
          )

          yield* out.line('')
          yield* out.line('Model & approvals')
          yield* print(
            block([
              { key: 'model', value: modelValue(model) },
              { key: 'approvals', value: approvalValue(info.approvals) },
            ]),
          )

          if (settings.verbose) {
            yield* out.line('')
            yield* out.line(`Builtins (${builtin.length})`)
            yield* print(columns(builtin, width, '  '))
          }

          // What this machine is doing right now, each line naming the command that shows more of it.
          const lines = running.runs === null ? [] : runLines(running.runs, now)
          const managed = running.processes ?? []
          const activity: Array<string> = []
          if (inbox !== null && (inbox.decoded.unread > 0 || inbox.decoded.needsYou > 0))
            activity.push(
              ...block([
                {
                  key: 'inbox',
                  value: `${inbox.decoded.unread} unread · ${inbox.decoded.needsYou} need you${inbox.decoded.unread > 0 ? ' · mao inbox' : ''}`,
                },
              ]),
            )
          activity.push(...lines)
          for (const process of managed)
            activity.push(`  process ${process.name} ${process.status} · ${TextKit.age({ now, at: process.startedAt, style: 'detail' })} · mao ps`)
          if (running.keepAwake !== null) {
            const holders = running.keepAwake.holders.map(holder => holder.label).join(', ')
            const count = running.keepAwake.holders.length
            activity.push(`  keep awake ${TextKit.plural({ count: count, one: 'holder' })}: ${holders} · ${running.keepAwake.inhibitor}`)
          }
          if (running.leftovers !== null) activity.push(`  leftovers ${running.leftovers.items.length} · mao leftovers`)
          for (const item of statusItems?.decoded ?? []) activity.push(`  ${item.text}`)

          yield* out.line('')
          if (activity.length > 0) {
            yield* out.line('Activity')
            yield* print(activity)
          } else if (running.runs === null)
            // Nothing was readable: say that, never that nothing runs — the two are different answers.
            yield* out.line(presentation.statusLabel('warning', { color: settings.color, word: 'activity is unreadable: runs.list is not served here' }))
          else
            yield* out.line(
              presentation.statusLabel('idle', {
                color: settings.color,
                // This machine is idle, which says nothing about the others. A probe that ran said its own answer in the
                // Elsewhere block below, and a probe nobody asked for is named here rather than implying a quiet world.
                word: elsewhere === null || elsewhere.decoded.runs === null ? (probe ? 'nothing runs here' : notChecked) : 'nothing runs here',
              }),
            )

          // The places this installation could ask, after what runs here: one row each, and — when `--probe` asked — the
          // block always prints, because "no live scan" and "nobody else runs anything" are answers a person needs to
          // read, and neither is the idle line's business.
          const places = elsewhere === null ? [] : elsewhereLines(elsewhere.decoded, probe)
          if (places.length > 0) {
            yield* out.line('')
            yield* out.line('Elsewhere')
            yield* print(places)
          }

          // Where this command ran, when a turn exported it into an agent's shell.
          for (const [name, value] of context) yield* out.line(`${name} ${value}`)
        }),
      )
    }),
  )
