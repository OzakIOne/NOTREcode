import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { improveApply, improveDismiss, improveProposals, improveReview, Proposal } from '../contracts.ts'
import { Effect, Option, Record, Schema } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { describeError } from '@notrecode/web-plugin/errors'
import { KernelClient } from '@notrecode/web-plugin/client'
import { PanelParts, panelClasses } from '@notrecode/web-plugin/panel'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * The Improve panel (`plans/work/ui-parity.md` §4.15, r85 forms round): the open findings the self-improve plugin raised,
 * one decision each. The owner read the old section and said he had no idea what to do with the results and that the Apply
 * dialog was weird, so every row carries the same three things in the same order:
 *
 * 1. one primary, Fix with an agent: the page starts a thread whose first message is `threadTask`, the finding written as
 *    a task with its evidence and its proof, and opens it. No page dialog, no `confirm` flag: acting is starting work.
 * 2. one secondary, Dismiss: its four reasons open in the row (Dependabot's and Sentry's ring around it), a click stores
 *    `improve.dismiss` with the reason, and the notice keeps an Undo for as long as it shows.
 * 3. Apply this patch, only on a finding that carries one: it folds the patch out in the row and the second click writes
 *    it through `improve.apply` (human-only, `confirm: true`); the diff is the question, so no dialog asks one.
 *
 * What the row shows first is what the finding is about: its title, its hits, one example of the repeated text, and the
 * one line on what changes if it lands. The other quotes, the cited events and the before/after commands wait behind
 * `See the evidence`, because four copies of one error and two shell commands told a person nothing.
 *
 * The section is a view, not a form: Run review (`improve.review`) re-reads the recorded friction with deterministic rules,
 * and the edge of the list offers the other way to go: a question for an agent, answered on the page, that starts a thread
 * too (the settings page is its own dialog, so a page dialog here would be a dialog on a dialog).
 */

export const ImproveMessage = UiSchema.TaggedEnum({
  Loaded: { proposals: Schema.Array(Proposal) },
  /** What `improve.review` raised, with the review's warnings: the proposals join the list, nothing re-reads. */
  Reviewed: { proposals: Schema.Array(Proposal), warnings: Schema.Array(Schema.String) },
  /** The proposal the write returned, with its resolution: the row leaves the open list and the notice says why. */
  Applied: { proposal: Proposal },
  Dismissed: { proposal: Proposal },
  /** The thread a Fix with an agent or a question started, so the row names it and can open it. */
  ThreadStarted: { id: Schema.String, thread: Schema.String, title: Schema.String },
  /** The start failed (`threads.create` or `messages.send`): the row says why and keeps its button. */
  ThreadFailed: { id: Schema.String, message: Schema.String },
  ClickedReview: {},
  ClickedFix: { id: Schema.String },
  /** Apply folds the patch out; `apply-confirm` writes it. One command, two clicks, and the diff is the question. */
  ClickedApply: { id: Schema.String },
  /** Which row shows its full evidence, its patch, or its dismissal reasons; one at a time. */
  Toggled: { id: Schema.String, fold: Schema.Literals(['evidence', 'patch', 'dismiss']) },
  DismissedWith: { id: Schema.String, reason: Schema.String },
  Undone: {},
  TypedQuestion: { value: Schema.String },
  /** A started thread opens in the page (`thread.open`, as the palette runs it): the row's Open, or the question's answer. */
  ClickedThread: { thread: Schema.String, title: Schema.String },
  ClickedAsk: { take: Schema.Boolean },
  Failed: { message: Schema.String },
})

/** Each finding starts as work: the title of the thread, the finding as its task. */
export const threadTitle = (proposal: Proposal): string => proposal.title.slice(0, 120)

const bullets = (lines: ReadonlyArray<string>): string => lines.map(line => `- ${line}`).join('\n')

/**
 * The finding written as a task for the thread it starts: what was seen, one example, the proof that shows it is done,
 * and what to do. A person who reads the thread first sees the same thing the row showed.
 */
export const threadTask = (proposal: Proposal): string => {
  const example = proposal.samples[0]
  const proof = proposal.proof ?? null
  return [
    `A recorded finding from the harness's own friction log (improve ${proposal.id}, target ${proposal.target}).`,
    '',
    bullets([
      `**What to change**: ${proposal.title}`,
      `**Why**: ${proposal.rationale}`,
      `**Seen**: ${TextKit.plural({ count: proposal.hits, one: 'hit' })} across ${TextKit.plural({ count: proposal.threads, one: 'thread' })}`,
      ...(example === undefined ? [] : [`**One example**: “${example}”`]),
      ...(proof === null ? [] : [`**Reproduce**: \`${proof.before}\``, `**Done when**: \`${proof.after}\``]),
    ]),
    '',
    'Read the evidence before changing anything; if it does not reproduce, say so and stop instead of guessing.',
  ].join('\n')
}

/** The reasons a Dismiss offers: Dependabot's and Sentry's set, in the words a person uses here. */
const dismissReasons = [
  { id: 'not-real', label: 'Not a real problem', stored: 'Not a real problem' },
  { id: 'fixed', label: 'Fixed elsewhere', stored: 'Fixed elsewhere' },
  { id: 'wont-fix', label: "Won't fix", stored: "Won't fix" },
  { id: 'duplicate', label: 'Duplicate', stored: 'Duplicate' },
] as const

/** `improve.proposals`: the open ones, newest first. Settled proposals (applied, accepted, dismissed) are the CLI's and `improve.verdict`'s. */
export class LoadProposals extends Command.Service<LoadProposals>()('improve-island/LoadProposals', {
  args: {},
  success: ImproveMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(improveProposals, { status: 'open', limit: 50 }).pipe(
          Effect.match({
            onSuccess: ({ proposals }) => ImproveMessage.Loaded({ proposals }),
            onFailure: error => ImproveMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `improve.review`: recurring friction becomes proposals. Deterministic rules only unless the installation pays for the model review. */
export class RunReview extends Command.Service<RunReview>()('improve-island/RunReview', {
  args: {},
  success: ImproveMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(improveReview, {}).pipe(
          Effect.match({
            onSuccess: ({ proposals, warnings }) => ImproveMessage.Reviewed({ proposals, warnings }),
            onFailure: error => ImproveMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `improve.apply`: the one write. `confirm: true` follows a person clicking a folded-out diff, never a default. */
export class ApplyProposal extends Command.Service<ApplyProposal>()('improve-island/ApplyProposal', {
  args: { id: Schema.String },
  success: ImproveMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        client.invoke(improveApply, { id, confirm: true }).pipe(
          Effect.match({
            onSuccess: proposal => ImproveMessage.Applied({ proposal }),
            onFailure: error => ImproveMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `improve.dismiss`: the reason is required and comes from a chip (the optional note the CLI takes stays a CLI thing). */
export class DismissProposal extends Command.Service<DismissProposal>()('improve-island/DismissProposal', {
  args: { id: Schema.String, reason: Schema.String },
  success: ImproveMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id, reason }: { readonly id: string; readonly reason: string }) =>
        client.invoke(improveDismiss, { id, reason }).pipe(
          Effect.match({
            onSuccess: proposal => ImproveMessage.Dismissed({ proposal }),
            onFailure: error => ImproveMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/**
 * `threads.create` then `messages.send`: this page's commands for a thread (`thread.create`, `thread.focus`), which is also
 * what an agent's WebMCP call runs. The row reports `ThreadStarted` with the id, or `ThreadFailed` with the recovery.
 */
export class StartThread extends Command.Service<StartThread>()('improve-island/StartThread', {
  args: { id: Schema.String, title: Schema.String, prompt: Schema.String },
  success: ImproveMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id, title, prompt }: { readonly id: string; readonly title: string; readonly prompt: string }) =>
        client.invokeById('threads.create', { title }).pipe(
          Effect.flatMap(output =>
            Effect.gen(function* () {
              const thread = typeof output === 'string' ? output : threadIdOf(output)
              if (thread === '') return ImproveMessage.ThreadFailed({ id, message: 'threads.create answered without a thread id; check the threads plugin.' })
              return yield* client.invokeById('messages.send', { thread, parts: [{ _tag: 'Text', text: prompt }] }).pipe(
                Effect.match({
                  onSuccess: () => ImproveMessage.ThreadStarted({ id, thread, title }),
                  onFailure: error =>
                    ImproveMessage.ThreadFailed({
                      id,
                      message: `The thread ${thread} started, but its task did not post: ${describeError(error)}`,
                    }),
                }),
              )
            }),
          ),
          Effect.catch(error => Effect.succeed(ImproveMessage.ThreadFailed({ id, message: describeError(error) }))),
        )
    }),
  )
}

/** `threads.create`'s answer: the thread id, which every output of it carries from `id` or `thread.id`. */
const ThreadIdAnswer = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  thread: Schema.optionalKey(Schema.Struct({ id: Schema.optionalKey(Schema.String) })),
})

const threadIdOf = (output: Schema.Json): string =>
  Option.match(Schema.decodeUnknownOption(ThreadIdAnswer)(output), {
    onNone: () => '',
    onSome: answer => answer.id ?? answer.thread?.id ?? '',
  })

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    paddingBlock: 1.25,
    paddingInline: 1.5,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  /** Title, then the one line under it: the finding, never the finding's type as a badge in front of it. */
  titleRow: css.class({ display: 'flex', alignItems: 'baseline', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ flex: '1 1 auto', minWidth: '0px', margin: 0, fontSize: 'md', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  target: css.class({ flex: 'none', color: 'fg-muted', fontSize: '2xs' }),
  /** “3 more” after the example, in place: the same quiet link watchtower uses for Show all. */
  more: css.class({
    border: 0,
    marginInlineStart: '6px',
    padding: 0,
    backgroundColor: 'transparent',
    color: 'accent-ink',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { textDecoration: 'underline' },
  }),
  facts: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  example: css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted', fontFamily: 'mono', overflowWrap: 'anywhere' }),
  actions: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    marginTop: 0.5,
    phone: { display: 'grid', gridTemplateColumns: '1fr 1fr' },
  }),
  primaryAction: css.class({ phone: { gridColumn: '1 / -1', minHeight: 'tap' } }),
  toolbar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, marginBottom: 1.25 }),
  /** One fold: the evidence, the diff, or the reasons. Hairline box, quiet, never a dialog. */
  fold: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    marginTop: 0.5,
    paddingBlock: 1,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
  }),
  samples: css.class({ margin: 0, paddingInline: 1.5, fontSize: 'sm', fontFamily: 'mono', color: 'fg-muted', overflowWrap: 'anywhere' }),
  proof: css.class({
    margin: 0,
    padding: 0,
    listStyle: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    fontSize: 'sm',
    fontFamily: 'mono',
    overflowWrap: 'anywhere',
  }),
  proofStep: css.class({ color: 'fg-muted', fontSize: 'xs', marginRight: 1 }),
  diff: css.class({
    margin: 0,
    padding: 1,
    maxHeight: '16rem',
    overflow: 'auto',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-raised',
    fontSize: 'xs',
    fontFamily: 'mono',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  foldTitle: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  reasons: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, phone: { display: 'grid', gridTemplateColumns: '1fr 1fr' } }),
  /** The thread a row started: a quiet line with the way into it. */
  threadLine: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, margin: 0, fontSize: 'sm', color: 'fg-muted' }),
  /** Undo rides the toast slot's corner (`rail-undo-toast.ts`'s pattern) so the last dismissal is one click back. */
  undo: css.class({
    alignSelf: 'flex-start',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    paddingBlock: 0.25,
    paddingInline: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    phone: { minHeight: 'tap' },
  }),
  ask: css.class({ display: 'flex', flexDirection: 'column', gap: 1, marginTop: 1.5 }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  fieldLabel: css.class({ fontSize: 'sm', color: 'fg-muted' }),
  question: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '32px',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    _focusVisible: { borderColor: 'accent' },
    phone: { minHeight: 'tap', fontSize: 'lg' },
  }),
  questionBox: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
}

const ImproveModel = Schema.Struct({
  proposals: Schema.Array(Proposal),
  /** The row whose fold is open, and which fold; `null` when none is. */
  open: Schema.NullOr(Schema.Struct({ id: Schema.String, fold: Schema.Literals(['evidence', 'patch', 'dismiss']) })),
  /** The thread each finding started, by proposal id: the row names it and opens it instead of starting a second. */
  threads: Schema.Record(Schema.String, Schema.Struct({ thread: Schema.String, title: Schema.String })),
  /** Why a row's start failed, by proposal id: the row keeps its button and shows the reason. */
  failed: Schema.Record(Schema.String, Schema.String),
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
  /** The question for an agent, and whether its box is open. */
  question: Schema.String,
  asking: Schema.Boolean,
})

type ImproveModel = typeof ImproveModel.Type
type ProposalRow = typeof Proposal.Type

const ImproveDef = Html.component({ name: 'Improve', model: ImproveModel, message: ImproveMessage, events: IslandEvents })

/** What the row can tell without the stored samples: the counts and which engine proposed it. */
const factsOf = (proposal: ProposalRow): string =>
  `${TextKit.plural({ count: proposal.hits, one: 'hit' })} · ${TextKit.plural({ count: proposal.threads, one: 'thread' })} · ${proposal.source}`

/** The review's answer: how many findings it raised, and what it could not do in this pass. */
const reviewedNotice = (created: number, warnings: ReadonlyArray<string>): string =>
  created === 0
    ? `No new finding.${warnings.length === 0 ? '' : ` ${warnings.join(' ')}`}`
    : `${TextKit.plural({ count: created, one: 'new finding' })}.${warnings.length === 0 ? '' : ` ${warnings.join(' ')}`}`

const without = <Value>(record: Record.ReadonlyRecord<string, Value>, key: string): Record.ReadonlyRecord<string, Value> =>
  Record.filter(record, (_, other) => other !== key)

/** One row: what the finding is, its one action, and the fold it opens. */
const proposalRow = ImproveDef.fragment((h, model: ImproveModel, proposal: ProposalRow) => {
  const open = model.open !== null && model.open.id === proposal.id ? model.open.fold : null
  const started = model.threads[proposal.id]
  const failed = model.failed[proposal.id]
  return h.li
    .key(proposal.id)
    .attr('data-proposal', proposal.id)
    .attr('data-proposal-status', proposal.status)
    .class(styles.row)
    .children(
      // The target word first, as GitHub leads a Dependabot alert with its severity; then the change itself.
      h.div
        .class(styles.titleRow)
        .children(
          h.span.attr('data-proposal-target', proposal.id).class(styles.target).children(targetWords[proposal.target]),
          h.h3.attr('data-proposal-title', proposal.id).class(styles.title).children(proposal.title),
        ),
      h.p.attr('data-proposal-facts', proposal.id).class(styles.facts).children(factsOf(proposal)),
      proposal.samples[0] === undefined
        ? []
        : h.p
            .class(styles.example)
            // One paragraph: the quote, then how many more the finding holds. Inline children keep the line rhythm
            // when the quote wraps (a wrapped flex row would space its lines apart, council round 2).
            .children(
              h.span
                .attr('data-proposal-example', proposal.id)
                // Untrusted text copied from an error: rendered as text, never as a link or markup.
                .children(`“${proposal.samples[0]}”`),
              proposal.samples.length > 1
                ? [
                    ' ',
                    h.button
                      .attr('type', 'button')
                      .attr('data-proposal-more', proposal.id)
                      .class(styles.more)
                      .on('click', () => ImproveMessage.Toggled({ id: proposal.id, fold: 'evidence' }))
                      .children(open === 'evidence' ? 'Hide' : `${proposal.samples.length - 1} more`),
                  ]
                : [],
            ),
      open === 'evidence' ? evidenceView(h, proposal) : [],
      failed === undefined ? [] : h.p.attr('data-proposal-state', proposal.id).attr('role', 'alert').class(inlineError).children(failed),
      // The thread the finding already started: its row names it and offers the way in, never a second one.
      started === undefined
        ? []
        : h.p
            .attr('data-proposal-state', proposal.id)
            .class(styles.threadLine)
            .children(
              'Thread started',
              Button(h, { props: { type: 'button' }, onPress: ImproveMessage.ClickedThread({ thread: started.thread, title: started.title }) })
                .attr('data-proposal-thread', 'open')
                .class(buttonClasses.ghostSm)
                .children('Open'),
            ),
      h.div.class(styles.actions).children(
        started === undefined
          ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ImproveMessage.ClickedFix({ id: proposal.id }) })
              .attr('data-proposal-action', 'fix')
              .class(classes(buttonClasses.primarySm, styles.primaryAction))
              .children('Fix with an agent')
          : [],
        // Apply exists only where a patch does: the second click writes what the fold showed.
        proposal.patch !== null && started === undefined
          ? open === 'patch'
            ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ImproveMessage.ClickedApply({ id: proposal.id }) })
                .attr('data-proposal-action', 'apply-confirm')
                .class(buttonClasses.primarySm)
                .children('Write these files')
            : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ImproveMessage.Toggled({ id: proposal.id, fold: 'patch' }) })
                .attr('data-proposal-action', 'apply')
                .class(buttonClasses.secondarySm)
                .children('Apply this patch…')
          : [],
        open === 'patch' ? patchView(h, proposal) : [],
        started === undefined
          ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ImproveMessage.Toggled({ id: proposal.id, fold: 'dismiss' }) })
              .attr('data-proposal-action', 'dismiss')
              .class(buttonClasses.secondarySm)
              .children('Dismiss')
          : [],
      ),
      open === 'dismiss' ? dismissView(h, proposal) : [],
    )
})

/** The words each target reads as beside the title (the stored ids stay in `data-proposal-target`). */
const targetWords = {
  'agents-md': 'Instructions',
  skill: 'Skill',
  config: 'Setting',
  test: 'Test',
  'plugin-fix': 'Plugin fix',
  docs: 'Docs',
} as const satisfies Record.ReadonlyRecord<ProposalRow['target'], string>

/** Everything the row folded away: the other quotes, how many events stood behind them, and the two commands that prove it. */
const evidenceView = ImproveDef.fragment((h, proposal: ProposalRow) => {
  const proof = proposal.proof ?? null
  return h.div
    .attr('data-proposal-evidence', proposal.id)
    .class(styles.fold)
    .children(
      h.p.class(styles.facts).children(proposal.rationale),
      h.ul.class(styles.samples).children(...proposal.samples.map((sample, index) => h.li.key(`${proposal.id}-${index}`).children(`“${sample}”`))),
      // The events `maxEvents` pruning deleted stay counted: the ids are what is left of them.
      h.p
        .class(styles.facts)
        .children(
          proposal.evidence === undefined || proposal.evidence.length === 0
            ? 'No event kept'
            : `${TextKit.plural({ count: proposal.evidence.length, one: 'event' })} counted`,
        ),
      proof === null
        ? []
        : h.ul
            .attr('data-proposal-proof', proposal.id)
            .class(styles.proof)
            .children(
              h.li.children(h.span.class(styles.proofStep).children('now'), h.span.attr('data-proposal-proof-before', proposal.id).children(proof.before)),
              h.li.children(h.span.class(styles.proofStep).children('done'), h.span.attr('data-proposal-proof-after', proposal.id).children(proof.after)),
            ),
    )
})

/** The patch the second click writes, as the file writes show it. */
const patchView = ImproveDef.fragment((h, proposal: ProposalRow) =>
  h.div
    .attr('data-proposal-diff', proposal.id)
    .class(styles.fold)
    .children(
      h.p.class(styles.facts).children('Written into this working copy. `jj diff` shows it and `jj restore <paths>` reverses it.'),
      h.pre
        .attr('data-proposal-patch', proposal.id)
        .class(styles.diff)
        .children(proposal.patch ?? ''),
    ),
)

/** The four reasons and the way out: one compact row under a one-line question, Cancel last (council round 2). */
const dismissView = ImproveDef.fragment((h, proposal: ProposalRow) =>
  h.div
    .attr('data-dismiss-menu', proposal.id)
    .attr('role', 'group')
    .attr('aria-label', `Why dismiss ${proposal.title}`)
    .class(styles.fold)
    .children(
      h.p.class(styles.foldTitle).children('Why dismiss it?'),
      h.div.class(styles.reasons).children(
        ...dismissReasons.map(reason =>
          Button(h, { props: { type: 'button' }, onPress: ImproveMessage.DismissedWith({ id: proposal.id, reason: reason.stored }) })
            .attr('data-dismiss-reason', reason.id)
            .class(buttonClasses.secondarySm)
            .children(reason.label),
        ),
        Button(h, { props: { type: 'button' }, onPress: ImproveMessage.Toggled({ id: proposal.id, fold: 'dismiss' }) })
          .attr('data-dismiss-reason', 'cancel')
          .class(buttonClasses.ghostSm)
          .children('Cancel'),
      ),
      h.p.class(styles.facts).children('It comes back only if the same friction turns up again.'),
    ),
)

export const ImproveNoDeps = ImproveDef.make({
  init: $ =>
    $.set({ proposals: [], open: null, threads: {}, failed: {}, notice: '', error: '', busy: true, question: '', asking: false }).run(LoadProposals.make({})),
  update: {
    Loaded: ($, { proposals }) => $.evolve({ proposals, busy: false, error: '' }),
    // The proposals the review raised are open and newest: they lead the list, and a row already shown is not doubled.
    Reviewed: ($, { proposals, warnings }) =>
      $.evolve({
        proposals: [...proposals, ...$.model.proposals.filter(row => !proposals.some(raised => raised.id === row.id))],
        busy: false,
        notice: reviewedNotice(proposals.length, warnings),
        error: '',
      }),
    Applied: ($, { proposal }) =>
      $.evolve({
        proposals: $.model.proposals.filter(row => row.id !== proposal.id),
        busy: false,
        open: null,
        notice: `Applied “${proposal.title}”. ${proposal.resolution ?? 'The patch is written.'}`,
        error: '',
      }),
    Dismissed: ($, { proposal }) =>
      $.evolve({
        proposals: $.model.proposals.filter(row => row.id !== proposal.id),
        busy: false,
        open: null,
        notice: `Dismissed “${proposal.title}”: ${proposal.resolution ?? 'no reason kept'}.`,
        error: '',
      }),
    // The row names the thread it started; the page opens what the person asked for (`ClickedThread`).
    ThreadStarted: ($, { id, thread, title }) =>
      id === 'ask'
        ? $.evolve({ busy: false, question: '', asking: false }).emit(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: thread, title } }))
        : $.evolve({
            busy: false,
            threads: { ...$.model.threads, [id]: { thread, title } },
            failed: without($.model.failed, id),
            notice: '',
          }),
    ThreadFailed: ($, { id, message }) =>
      $.evolve({ busy: false, failed: { ...$.model.failed, [id]: message }, notice: '', error: id.startsWith('ask') ? message : '' }),
    ClickedReview: $ => $.evolve({ busy: true, notice: '', error: '' }).run(RunReview.make({})),
    ClickedFix: ($, { id }) => {
      const proposal = $.model.proposals.find(row => row.id === id)
      if (proposal === undefined) return $.evolve({})
      return $.evolve({ busy: true, error: '', failed: without($.model.failed, id), notice: '' }).run(
        StartThread.make({ id, title: threadTitle(proposal), prompt: threadTask(proposal) }),
      )
    },
    // The open fold decides which of the two clicks this is: the fold is the question, `apply-confirm` is the answer.
    ClickedApply: ($, { id }) => $.evolve({ busy: true, open: null, error: '' }).run(ApplyProposal.make({ id })),
    Toggled: ($, { id, fold }) => $.evolve({ open: $.model.open !== null && $.model.open.id === id && $.model.open.fold === fold ? null : { id, fold } }),
    DismissedWith: ($, { id, reason }) => $.evolve({ busy: true, open: null, error: '' }).run(DismissProposal.make({ id, reason })),
    // Undo reads the list again: the dismissed row is stored as dismissed, and the read brings back what is still open.
    Undone: $ => $.evolve({ busy: true, notice: '' }).run(LoadProposals.make({})),
    TypedQuestion: ($, { value }) => $.evolve({ question: value }),
    ClickedAsk: ($, { take }) => {
      if (!take) return $.evolve({ asking: true })
      const question = $.model.question.trim()
      if (question === '') return $.evolve({})
      return $.evolve({ busy: true, error: '', notice: '' }).run(StartThread.make({ id: 'ask', title: question.slice(0, 120), prompt: question }))
    },
    ClickedThread: ($, { thread, title }) => $.emit(IslandEvents.RunCommand({ command: 'thread.open', input: { threadId: thread, title } })),
    Failed: ($, { message }) => $.evolve({ busy: false, open: null, error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'improve-panel')
      .attr('data-panel-page', '')
      .attr('aria-label', 'Improve')
      .attr('aria-busy', String(model.busy))
      .class(classes(panelClasses.pageLane, phoneTargets))
      .children(
        PanelParts.header(h, { title: 'Improve', count: model.proposals.length === 0 ? undefined : model.proposals.length }),
        h.p
          .attr('id', 'improve-error')
          .attr('role', model.error === '' ? 'status' : 'alert')
          .class(model.error === '' ? settingsNote : inlineError)
          .children(model.error),
        model.notice === ''
          ? []
          : h.p
              .attr('id', 'improve-notice')
              .attr('role', 'status')
              .class(settingsNote)
              .children(
                model.notice,
                ...(model.proposals.length < 50 && model.notice.startsWith('Dismissed')
                  ? [
                      Button(h, { props: { type: 'button' }, onPress: ImproveMessage.Undone() })
                        .attr('data-undo', 'last')
                        .class(styles.undo)
                        .children('Undo'),
                    ]
                  : []),
              ),
        h.div.class(styles.toolbar).children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ImproveMessage.ClickedReview() })
            .attr('data-action', 'review')
            .class(buttonClasses.secondarySm)
            .children('Run review'),
        ),
        model.proposals.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error !== ''
            ? []
            : h.p.attr('id', 'improve-empty').class(settingsNote).children('Nothing open. Run review to read the recorded friction again.')
          : h.ul
              .attr('id', 'improve-list')
              .class(styles.list)
              .children(...model.proposals.map(proposal => proposalRow(h, model, proposal))),
        askView(h, model),
      ),
})

/** The question for an agent: a thread whose task is the question, asked from the page, no second dialog. */
const askView = ImproveDef.fragment((h, model: ImproveModel) =>
  model.asking
    ? h.div
        .attr('id', 'improve-ask')
        .class(styles.ask)
        .children(
          h.label
            .class(styles.field)
            .attr('for', 'improve-ask-input')
            .children(
              h.span.class(styles.fieldLabel).children('Ask an agent about the findings'),
              h.input
                .attr('id', 'improve-ask-input')
                .attr('type', 'text')
                .attr('placeholder', 'Which one matters most, and why?')
                .attr('autocomplete', 'off')
                .class(styles.question)
                .value(model.question)
                .on('input', ({ value }) => ImproveMessage.TypedQuestion({ value })),
            ),
          h.div.class(styles.questionBox).children(
            Button(h, { props: { type: 'button', disabled: model.busy || model.question.trim() === '' }, onPress: ImproveMessage.ClickedAsk({ take: true }) })
              .attr('data-action', 'ask-send')
              .class(buttonClasses.primarySm)
              .children('Open a thread'),
            Button(h, { props: { type: 'button' }, onPress: ImproveMessage.ClickedAsk({ take: false }) })
              .attr('data-action', 'ask-cancel')
              .class(buttonClasses.ghostSm)
              .children('Cancel'),
          ),
        )
    : h.div.class(styles.ask).children(
        Button(h, { props: { type: 'button' }, onPress: ImproveMessage.ClickedAsk({ take: false }) })
          .attr('data-action', 'ask')
          .class(buttonClasses.ghostSm)
          .children('Ask an agent…'),
      ),
)

/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const ImproveEvents = IslandEvents

/** Improve on Effect UI: its Commands read, review and settle through the page's connection. */
export const Improve = ImproveNoDeps.pipe(
  Component.provide([LoadProposals.layer, RunReview.layer, ApplyProposal.layer, DismissProposal.layer, StartThread.layer]),
)

export default { component: Improve, events: ImproveEvents } satisfies IslandModule
