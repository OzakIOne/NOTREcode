import { presentation, type StatusRole } from '@notrecode/cli-plugin/presentation'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Option, Schema } from 'effect'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { stepWords } from '../step-words.ts'

/**
 * The first-run checklist as a TUI screen: `onboarding.status` as a list of the steps this installation still owes, each
 * with the shared status word, the command that finishes it, and Enter to run the step's own fixing operation where it is
 * one plain call. `s` leaves a step alone and `o` offers it again, both through `onboarding.skip`.
 *
 * No step logs in from the terminal: a step whose fix needs its own CLI or a browser is never faked here, Enter shows
 * what is left with the command each one takes.
 */

/** The operation a step names as its fix, with the prompts its choices come from already resolved. */
const StepAction = Schema.Struct({
  operation: Schema.String,
  input: Schema.Json,
  label: Schema.String,
  prompts: Schema.Array(
    Schema.Struct({ key: Schema.String, label: Schema.String, default: Schema.NullOr(Schema.String), choices: Schema.Array(Schema.String) }),
  ),
})

/** One step, as much of `OnboardingStepStatus` as this screen reads. */
const Step = Schema.Struct({
  plugin: Schema.String,
  id: Schema.String,
  title: Schema.String,
  status: Schema.Literals(['done', 'todo', 'unavailable', 'skipped']),
  optional: Schema.Boolean,
  hint: Schema.String,
  note: Schema.optionalKey(Schema.String),
  command: Schema.NullOr(Schema.String),
  observed: Schema.optionalKey(Schema.Struct({ operation: Schema.String, path: Schema.NullOr(Schema.String), value: Schema.Json })),
  action: Schema.NullOr(StepAction),
})
type Step = typeof Step.Type

const Report = Schema.Struct({ complete: Schema.Boolean, steps: Schema.Array(Step) })

/** The step a row carries: `${plugin}/${id}` is what `onboarding.skip` takes, and the rest is what its fix reads. */
const stepOf = (row: ScreenRow) => ScreenSpecs.decode(Step, row.data)

/**
 * The shared status words: the role carries the glyph and, on a colour terminal, the colour, and the word carries what
 * the reader needs. A step nobody can check here reads like one the user skipped — neither blocks completion.
 */
const states = {
  done: { role: 'ok', word: 'done' },
  todo: { role: 'warning', word: 'needs setup' },
  unavailable: { role: 'idle', word: 'unavailable' },
  skipped: { role: 'idle', word: 'skipped' },
} satisfies Record<Step['status'], { role: StatusRole; word: string }>

const stateOf = (step: Step) => presentation.statusLabel(states[step.status].role, { word: states[step.status].word })

/** The one move that finishes a step, as a row names it: the command, the key, or the hint the step already carries. */
const nextOf = (step: Step) =>
  step.command ?? (step.action === null ? (step.status === 'done' ? 'nothing left to do' : 'follow the hint') : `${step.action.label} with ⏎`)

/** One step per row, in the order a first run asks them, under the installation's own steps first. */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Report, output).steps.map(step => ({
    key: `${step.plugin}/${step.id}`,
    label: `${stateOf(step)} ${step.title}`,
    detail: `${step.plugin}${step.optional ? ' · optional' : ''} · ${nextOf(step)}`,
    section: step.plugin === 'harness' ? 'installation' : step.plugin,
    data: step,
  }))

/**
 * Enter runs the step's fix when it is one plain call — trust the project, adopt the logins already on this machine — the
 * step's own operation reached through `tools.call`, so one screen row per step still runs that step's operation and no
 * other. A step that needs a prompt, a terminal or a browser is not run with answers nobody chose: Enter reads the
 * checklist again instead, which names the command each one takes.
 */
const runInput = (row: ScreenRow) => {
  const step = stepOf(row)
  const action = step.action
  return action !== null && action.prompts.length === 0
    ? { operation: action.operation, input: action.input }
    : { operation: 'onboarding.status', input: { plugin: step.plugin } }
}

const lines = (step: Step): ReadonlyArray<string> => [
  `${stateOf(step)} ${step.title}`,
  `  ${stepWords(step)}`,
  ...(step.command === null && step.action === null ? [] : [`  next: ${nextOf(step)}`]),
]

/** What the check answered for a step whose fix ran and did not take effect, so the state is not a guess. */
const observedOf = (step: Step) =>
  step.observed === undefined ? [] : [`  ${step.observed.operation} ${step.observed.path ?? '(value)'} is ${JSON.stringify(step.observed.value)}`]

/**
 * What Enter answered: the steps still left with the move each one takes, or — when the step's fix ran — its own operation
 * output, as JSON.
 */
const resultText = (output: Schema.Json): string => {
  const report = Schema.decodeUnknownOption(Report)(output)
  if (Option.isNone(report)) return JSON.stringify(output, null, 2)
  const left = report.value.steps.filter(step => step.status !== 'done')
  if (left.length === 0) return 'every step is done or left alone: nothing is waiting'
  return [`${TextKit.plural({ count: left.length, one: 'step' })} left`, ...left.flatMap(step => ['', ...lines(step), ...observedOf(step)])].join('\n')
}

/** The checklist of what this installation still owes: run a step's fix, skip one or offer it again. */
const setupScreen: ScreenSpec = {
  id: 'setup',
  title: 'Setup',
  slash: 'setup',
  load: { operation: 'onboarding.status', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Run the step',
      operation: 'tools.call',
      input: runInput,
      // Trusting a project and adopting a login change this installation: the second press is the person's.
      confirm: true,
      after: 'result',
      format: resultText,
    },
    {
      key: 's',
      label: 'Skip',
      operation: 'onboarding.skip',
      input: row => {
        const step = stepOf(row)
        return { plugin: step.plugin, id: step.id }
      },
      confirm: false,
      after: 'reload',
    },
    {
      key: 'o',
      label: 'Offer again',
      operation: 'onboarding.skip',
      input: row => {
        const step = stepOf(row)
        return { plugin: step.plugin, id: step.id, skipped: false }
      },
      confirm: false,
      after: 'reload',
    },
  ],
}

export default setupScreen
