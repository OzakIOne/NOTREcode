import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Popover } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { anchoredPanel } from './anchored-panel.ts'
import { buttonClasses } from './button-classes.ts'
import { copyText } from './clipboard.ts'
import { KernelClient } from './client.ts'
import { CloudDraft } from './cloud-draft.ts'
import { CloudOperations } from './cloud-operations.ts'
import { classes, inlineError, phoneTargets } from './design.ts'
import { describeError } from './errors.ts'
import { iconMasks } from './icons.ts'
import { Effect, Schema } from 'effect'
import { planKeyOf, sendLock, unsureSessionStates } from './cloud-send-lock.ts'

/**
 * A provider's cloud session, hung from the Runs on chip (`Runs on` › Codex cloud… / Claude Code cloud…). It shows what
 * leaves this machine before anything is sent: the rows come from `cloud.start` without `confirm` (the plan), so nothing is
 * spent until the one button is pressed. Codex: the environment and the clone, a tick for the GitHub app access, and "Send
 * to OpenAI", never the Enter default. Claude Code: copy the message and open claude.ai/code, paste the session link back,
 * and add it. Closing hands back what was typed (`Closed.draft`) so the next open restores it.
 */

const Provider = Schema.Literals(['codex', 'claude'])

const Plan = Schema.Struct({
  account: Schema.String,
  works: Schema.String,
  environment: Schema.NullOr(Schema.String),
  leaves: Schema.Array(Schema.String),
  warnings: Schema.Array(Schema.String),
  next: Schema.String,
})
const Setup = Schema.Struct({ environment: Schema.String, clone: Schema.String })
const Places = Schema.Struct({ places: Schema.Array(Schema.Struct({ provider: Provider, setup: Schema.NullOr(Setup) })) })
const decodePlaces = Schema.decodeUnknownEffect(Places)
const SessionView = Schema.Struct({ id: Schema.String, state: Schema.String, url: Schema.NullOr(Schema.String), next: Schema.String })
const StartAnswer = Schema.Struct({ sent: Schema.Boolean, plan: Plan, session: Schema.NullOr(SessionView) })
const decodeStart = Schema.decodeUnknownEffect(StartAnswer)
const decodeAdded = Schema.decodeUnknownEffect(SessionView)
/** What a person saw at the provider for an unsure session (`cloud.check`). */
const Found = Schema.Literals(['running', 'ended', 'not-there'])

/** The rows the sheet's plan read gave, or the one thing a person fixes first. */
export interface CloudSheetProps {
  readonly id: string
  /** The Runs on chip the sheet hangs from. */
  readonly anchor: string
  readonly provider: typeof Provider.Type
  /** The folder the thread starts from: a clean disposable clone for Codex, as the sheet's clone field asks. */
  readonly path: string
  /** What the composer holds, the exact message that will be sent. */
  readonly message: string
  readonly draft: typeof CloudDraft.Type
  /** The operation ids the sheet calls, named by the page that opens it. */
  readonly operations: CloudOperations
}

const CloudSheetProps = Schema.Struct({
  id: Schema.String,
  anchor: Schema.String,
  provider: Provider,
  path: Schema.String,
  message: Schema.String,
  draft: CloudDraft,
  operations: CloudOperations,
})

/** What the page hears: the sheet closed with the session it recorded (`''` when dismissed) and the draft left typed; Back. */
export const CloudSheetEvents = UiSchema.TaggedEnum({
  Closed: { session: Schema.String, draft: CloudDraft },
  WentBack: { draft: CloudDraft },
})

export const CloudSheetMessage = UiSchema.TaggedEnum({
  TypedEnvironment: { value: Schema.String },
  TypedClone: { value: Schema.String },
  /** The message that will be sent, as the person edits it: a change clears the plan, like the fields do. */
  TypedMessage: { value: Schema.String },
  ToggledVerified: { checked: Schema.Boolean },
  TypedLink: { value: Schema.String },
  /** `key` is the fields the plan was asked for; an answer for fields since edited is ignored. */
  Planned: { plan: Schema.NullOr(Plan), error: Schema.String, key: Schema.String },
  /** `cloud.places` answered for this folder: the environment and clone remembered for Codex, prefilled once. */
  LoadedSetup: { setup: Schema.NullOr(Setup) },
  PressedSend: {},
  PressedCheck: { found: Found },
  Checked: { found: Found, session: Schema.NullOr(SessionView), error: Schema.String },
  Sent: { session: Schema.NullOr(SessionView), error: Schema.String },
  PressedCopyPrompt: {},
  CopiedPrompt: { ok: Schema.Boolean },
  PressedAddLink: {},
  Added: { session: Schema.NullOr(SessionView), error: Schema.String },
  PressedDone: {},
  PressedClose: {},
  PressedBack: {},
})

const CloudSheetModel = Schema.Struct({
  message: Schema.String,
  environment: Schema.String,
  clone: Schema.String,
  verified: Schema.Boolean,
  link: Schema.String,
  plan: Schema.NullOr(Plan),
  /** The fields the held plan answers for (`planKeyOf`), `null` while no plan is held. */
  planKey: Schema.NullOr(Schema.String),
  busy: Schema.Literals(['', 'planning', 'sending', 'adding', 'checking']),
  error: Schema.String,
  session: Schema.NullOr(SessionView),
  copied: Schema.Boolean,
  /** The copy found no clipboard: the hint says to copy the message by hand. */
  copyFailed: Schema.Boolean,
})

/** The repository a plan names in its `works on` row: the part before the commit. */
const repositoryOf = (works: string) => works.split(' @ ')[0] ?? works

/** What the sheet sends from its fields, once every field is valid; `null` while one is not. */
const startInput = (
  model: { readonly message: string; readonly environment: string; readonly clone: string; readonly verified: boolean },
  plan: typeof Plan.Type | null,
) => {
  const environment = model.environment.trim()
  const clone = model.clone.trim()
  if (!/^[A-Za-z0-9][\w.-]{0,127}$/u.test(environment) || !clone.startsWith('/') || model.message.trim() === '') return null
  return {
    message: model.message,
    environment,
    path: clone,
    // The tick is one confirmation per environment and account: asked again only while the plan says it is not saved yet.
    ...(model.verified && plan !== null ? { verifiedAccess: repositoryOf(plan.works) } : {}),
  }
}

export class PlanCodex extends Command.Service<PlanCodex>()('cloud-sheet/PlanCodex', {
  args: {
    input: Schema.Struct({ message: Schema.String, environment: Schema.String, path: Schema.String, verifiedAccess: Schema.optionalKey(Schema.String) }),
    key: Schema.String,
    operations: CloudOperations,
  },
  success: CloudSheetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ input, key, operations }) =>
          client.invokeById(operations.start, input).pipe(
            Effect.flatMap(decodeStart),
            Effect.map(answer => CloudSheetMessage.Planned({ plan: answer.plan, error: '', key })),
            Effect.catch(error => Effect.succeed(CloudSheetMessage.Planned({ plan: null, error: describeError(error), key }))),
          ),
    ),
  )
}

export class SendCodex extends Command.Service<SendCodex>()('cloud-sheet/SendCodex', {
  args: {
    input: Schema.Struct({ message: Schema.String, environment: Schema.String, path: Schema.String, verifiedAccess: Schema.optionalKey(Schema.String) }),
    operations: CloudOperations,
  },
  success: CloudSheetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ input, operations }) =>
          client.invokeById(operations.start, { ...input, confirm: true }).pipe(
            Effect.flatMap(decodeStart),
            Effect.map(answer => CloudSheetMessage.Sent({ session: answer.session, error: '' })),
            Effect.catch(error => Effect.succeed(CloudSheetMessage.Sent({ session: null, error: describeError(error) }))),
          ),
    ),
  )
}

export class AddClaude extends Command.Service<AddClaude>()('cloud-sheet/AddClaude', {
  args: { session: Schema.String, operations: CloudOperations },
  success: CloudSheetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ session, operations }) =>
          client.invokeById(operations.add, { session }).pipe(
            Effect.flatMap(decodeAdded),
            Effect.map(added => CloudSheetMessage.Added({ session: added, error: '' })),
            Effect.catch(error => Effect.succeed(CloudSheetMessage.Added({ session: null, error: describeError(error) }))),
          ),
    ),
  )
}

/** Records what a person saw at the provider for an unsure session; nothing is sent. */
export class CheckSession extends Command.Service<CheckSession>()('cloud-sheet/CheckSession', {
  args: { session: Schema.String, found: Found, operations: CloudOperations },
  success: CloudSheetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ session, found, operations }) =>
          client.invokeById(operations.check, { session, found }).pipe(
            Effect.flatMap(decodeAdded),
            Effect.map(answer => CloudSheetMessage.Checked({ found, session: answer, error: '' })),
            Effect.catch(error => Effect.succeed(CloudSheetMessage.Checked({ found, session: null, error: describeError(error) }))),
          ),
    ),
  )
}

/** Reads the remembered Codex setup for this folder (`cloud.places`, nothing is sent): the fields open with it. */
export class LoadSetup extends Command.Service<LoadSetup>()('cloud-sheet/LoadSetup', {
  args: { path: Schema.String, operations: CloudOperations },
  success: CloudSheetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ path, operations }) =>
          client.invokeById(operations.places, path === '' ? {} : { path }, { readOnly: true }).pipe(
            Effect.flatMap(decodePlaces),
            Effect.map(answer => CloudSheetMessage.LoadedSetup({ setup: answer.places.find(place => place.provider === 'codex')?.setup ?? null })),
            Effect.orElseSucceed(() => CloudSheetMessage.LoadedSetup({ setup: null })),
          ),
    ),
  )
}

/** Copies the message and opens claude.ai/code in a new tab; nothing is sent by either. */
export class CopyPrompt extends Command.Service<CopyPrompt>()('cloud-sheet/CopyPrompt', {
  args: { text: Schema.String },
  success: CloudSheetMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text }) =>
      copyText(text).pipe(
        Effect.tap(() => Effect.sync(() => globalThis.open('https://claude.ai/code', '_blank', 'noopener'))),
        Effect.map(ok => CloudSheetMessage.CopiedPrompt({ ok })),
      ),
    ),
  )
}

const styles = {
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  row: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, fontSize: 'sm', color: 'fg-muted', overflowWrap: 'anywhere' }),
  label: css.class({ color: 'fg-subtle', fontSize: 'xs', fontWeight: 'medium' }),
  value: css.class({ color: 'fg' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'md',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-1px' },
    phone: { minHeight: 'tap', fontSize: 'lg' },
  }),
  tick: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 'sm', color: 'fg' }),
  fold: css.class({ fontSize: 'sm', color: 'fg-muted' }),
  error: css.class({ margin: 0 }),
  link: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', lineHeight: 'base' }),
}

const CloudSheetDef = Html.component({
  name: 'CloudSheetDialog',
  props: CloudSheetProps,
  model: CloudSheetModel,
  message: CloudSheetMessage,
  events: CloudSheetEvents,
})

const draftOf = (
  model: { readonly message: string; readonly environment: string; readonly clone: string; readonly verified: boolean; readonly link: string },
  composed: string,
): typeof CloudDraft.Type => ({
  // The composer's text is not kept: only an edit is, so a later open shows what the composer holds now.
  message: model.message === composed ? null : model.message,
  environment: model.environment,
  clone: model.clone,
  verified: model.verified,
  link: model.link,
})

/** The plan command for these fields; its answer carries the key so a late one for other fields is ignored. */
const planCommand = (next: typeof CloudSheetModel.Type, operations: CloudOperations) => {
  const input = startInput(next, null)
  return input === null ? null : PlanCodex.make({ input, key: planKeyOf(next.environment, next.clone, next.message), operations })
}

/** Whether Send is locked, from the fields and the plan held for them (`sendLock`). */
const lockOf = (model: typeof CloudSheetModel.Type) =>
  sendLock({
    plan: model.plan,
    planKey: model.planKey,
    currentKey: planKeyOf(model.environment, model.clone, model.message),
    verified: model.verified,
    busy: model.busy,
    session: model.session,
  })

export const CloudSheetDialogNoDeps = CloudSheetDef.make({
  init: $ => {
    const opened = $.set({
      ...$.props.draft,
      // The composer's text, unless the person edited the message in an earlier open.
      message: $.props.draft.message ?? $.props.message,
      // A remembered setup prefills what the draft has not set yet; the clone defaults to the folder the thread starts from.
      clone: $.props.draft.clone === '' ? $.props.path : $.props.draft.clone,
      plan: null,
      planKey: null,
      busy: '',
      error: '',
      session: null,
      copied: false,
      copyFailed: false,
    })
    return $.props.provider === 'codex' ? opened.run(LoadSetup.make({ path: $.props.path, operations: $.props.operations })) : opened
  },
  update: {
    // Editing a field drops the plan held for the old fields: Send waits for the plan of the new ones.
    TypedEnvironment: ($, { value }) => {
      const next = { ...$.model, environment: value }
      const command = planCommand(next, $.props.operations)
      const evolved = $.evolve({ environment: value, plan: null, planKey: null, error: '' })
      return command === null ? evolved : evolved.run(command)
    },
    TypedMessage: ($, { value }) => {
      const next = { ...$.model, message: value }
      const command = planCommand(next, $.props.operations)
      // An edit clears the copy state: the button says Copy again for the text as it is now.
      const evolved = $.evolve({ message: value, plan: null, planKey: null, error: '', copied: false, copyFailed: false })
      return command === null ? evolved : evolved.run(command)
    },
    TypedClone: ($, { value }) => {
      const next = { ...$.model, clone: value }
      const command = planCommand(next, $.props.operations)
      const evolved = $.evolve({ clone: value, plan: null, planKey: null, error: '' })
      return command === null ? evolved : evolved.run(command)
    },
    ToggledVerified: ($, { checked }) => $.evolve({ verified: checked, error: '' }),
    Planned: ($, { plan, error, key }) => {
      // An answer for fields that were edited since it was asked is dropped: it must not unlock Send.
      if (key !== planKeyOf($.model.environment, $.model.clone, $.model.message)) return $
      return $.evolve({ plan, planKey: plan === null ? null : key, error })
    },
    LoadedSetup: ($, { setup }) => {
      if (setup === null || $.model.environment !== '' || $.model.clone !== $.props.path) return $
      const next = { ...$.model, ...setup }
      const command = planCommand(next, $.props.operations)
      const evolved = $.evolve({ environment: setup.environment, clone: setup.clone, plan: null, planKey: null })
      return command === null ? evolved : evolved.run(command)
    },
    PressedSend: $ => {
      const input = startInput($.model, $.model.plan)
      if (input === null || $.model.plan === null || lockOf($.model).disabled) return $
      return $.evolve({ busy: 'sending', error: '' }).run(
        SendCodex.make({ input: { ...input, verifiedAccess: input.verifiedAccess ?? repositoryOf($.model.plan.works) }, operations: $.props.operations }),
      )
    },
    Sent: ($, { session, error }) => (session === null ? $.evolve({ busy: '', error }) : $.evolve({ busy: '', session, error: '' })),
    PressedCopyPrompt: $ => $.run(CopyPrompt.make({ text: $.model.message })),
    CopiedPrompt: ($, { ok }) => $.evolve({ copied: ok, copyFailed: !ok }),
    PressedAddLink: $ => {
      // The server reads the link (`cloud.add` refuses anything but a claude.ai/code session), so the sheet only checks it is not empty.
      if ($.model.link.trim() === '') return $.evolve({ error: 'Paste the session link from claude.ai/code, or its id.' })
      return $.evolve({ busy: 'adding', error: '' }).run(AddClaude.make({ session: $.model.link.trim(), operations: $.props.operations }))
    },
    Added: ($, { session, error }) => (session === null ? $.evolve({ busy: '', error }) : $.evolve({ busy: '', session, error: '' })),
    PressedCheck: ($, { found }) => {
      const session = $.model.session
      if (session === null) return $
      return $.evolve({ busy: 'checking', error: '' }).run(CheckSession.make({ session: session.id, found, operations: $.props.operations }))
    },
    Checked: ($, { found, session, error }) => {
      if (session === null) return $.evolve({ busy: '', error })
      // Not there: nothing was made at the provider, so the sheet is open to send again.
      if (found === 'not-there') return $.evolve({ busy: '', session: null, error: 'Nothing was made at OpenAI, so Send is open again.' })
      return $.evolve({ busy: '', session, error: '' })
    },
    PressedDone: $ => $.emit(CloudSheetEvents.Closed({ session: $.model.session?.id ?? '', draft: draftOf($.model, $.props.message) })),
    PressedClose: $ => $.emit(CloudSheetEvents.Closed({ session: '', draft: draftOf($.model, $.props.message) })),
    PressedBack: $ => $.emit(CloudSheetEvents.WentBack({ draft: draftOf($.model, $.props.message) })),
    TypedLink: ($, { value }) => $.evolve({ link: value, error: '' }),
  },
  view: (h, model) => {
    const id = (name: string) => `${h.props.id}-${name}`
    const title = h.props.provider === 'codex' ? 'Codex cloud' : 'Claude Code cloud'
    const row = (label: string, value: string) =>
      h.div.class(styles.row).children(h.span.class(styles.label).children(label), h.span.class(styles.value).children(value))
    const input = (name: string, value: string, placeholder: string) =>
      h.input
        .attr('type', 'text')
        .attr('id', id(name))
        .attr('autocomplete', 'off')
        .attr('spellcheck', 'false')
        .attr('placeholder', placeholder)
        .attr(`data-cloud-${name}`, '')
        .class(styles.input)
        .value(value)
    const error =
      model.error === '' ? null : h.p.attr('role', 'alert').attr('data-cloud-error', '').class(classes(inlineError, styles.error)).children(model.error)
    return Popover(h, {
      key: 'cloud-sheet-popover',
      props: {
        open: true,
        id: id('popover'),
        anchor: h.props.anchor,
        side: 'top',
        align: 'start',
        sideOffset: 8,
        collisionPadding: 8,
        collisionAvoidance: { side: 'flip', align: 'shift', fallbackAxisSide: 'none' },
        finalFocus: false,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: ({ reason }) => (reason === 'focus-out' ? undefined : CloudSheetMessage.PressedClose()),
        Settled: () => undefined,
      },
      view: popover => {
        const plan = model.plan
        // The message is the exact text that will be sent (or copied): editable, and an edit clears the plan like the fields do.
        const messageField = h.div.class(styles.section).children(
          h.label.class(styles.field).attr('for', id('message')).children('Message'),
          popover
            .initialFocus(h.textarea)
            .attr('id', id('message'))
            .attr('rows', '4')
            .attr('data-cloud-message', '')
            .class(styles.input)
            .value(model.message)
            .on('input', ({ value }) => CloudSheetMessage.TypedMessage({ value })),
        )
        const codexBody = [
          messageField,
          h.div.class(styles.section).children(
            h.label.class(styles.field).attr('for', id('environment')).children('Environment id'),
            input('environment', model.environment, 'The id from the Codex environments page').on('input', ({ value }) =>
              CloudSheetMessage.TypedEnvironment({ value }),
            ),
            h.label.class(styles.field).attr('for', id('clone')).children('Clone path'),
            input('clone', model.clone, '/absolute/path/to/a/clean/clone').on('input', ({ value }) => CloudSheetMessage.TypedClone({ value })),
            h.a.attr('href', 'https://chatgpt.com/codex').attr('target', '_blank').attr('rel', 'noopener').class(styles.link).children('Where to find this ↗'),
          ),
          plan !== null &&
            h.div
              .attr('data-cloud-plan', '')
              .class(styles.section)
              .children(
                row('Works on', plan.works),
                row(
                  'Not included',
                  plan.warnings.filter(each => /not committed|on this machine only/u.test(each)).join(' ') ||
                    'Nothing: the commit is pushed and the folder is clean',
                ),
                row('Paid by', `Account ${plan.account}`),
                ...plan.leaves.map(leaf => row('Leaves your machine', leaf)),
                ...plan.warnings.map(warning => h.p.class(styles.note).children(warning)),
                row('Unknown', 'Whether the environment checks out the same commit'),
              ),
          h.label
            .class(styles.tick)
            .attr('data-cloud-verified', model.verified ? 'yes' : 'no')
            .children(
              h.input
                .attr('type', 'checkbox')
                .attr('checked', model.verified ? '' : undefined)
                .on('change', ({ checked }) => CloudSheetMessage.ToggledVerified({ checked: checked === true })),
              'I checked the GitHub app has access',
            ),
        ]
        const claudeBody = [
          messageField,
          h.div.class(styles.field).children(
            // Step 1 is the button that copies the message and opens claude.ai/code (`CopyPrompt`); its label follows the copy.
            h.button
              .attr('type', 'button')
              .attr('data-cloud-copy', '')
              .attr('data-cloud-copied', model.copied ? 'yes' : 'no')
              .class(buttonClasses.secondary)
              .on('click', CloudSheetMessage.PressedCopyPrompt())
              .children(model.copied ? 'Copied' : '1. Copy message and open claude.ai/code'),
            model.copyFailed && h.p.class(styles.note).attr('data-cloud-copy-hint', '').children('Select the message and copy it by hand'),
            h.p.class(styles.note).children('2. Paste the session link'),
            input('link', model.link, 'https://claude.ai/code/…').on('input', ({ value }) => CloudSheetMessage.TypedLink({ value })),
          ),
          row('Paid by', 'the account signed in on claude.ai'),
        ]
        const body = h.props.provider === 'codex' ? codexBody : claudeBody
        const lock = lockOf(model)
        const done =
          model.session !== null
            ? h.button
                .attr('type', 'button')
                .attr('data-cloud-done', '')
                .class(buttonClasses.primary)
                .on('click', CloudSheetMessage.PressedDone())
                .children('Done')
            : null
        const footer =
          h.props.provider === 'codex'
            ? [
                // One button: its label and its disabled state come from `sendLock`, so an unsure session is locked, not just relabelled.
                h.button
                  .attr('type', 'button')
                  .attr('data-cloud-send', '')
                  .attr('data-cloud-lock', lock.disabled ? 'locked' : 'open')
                  .attr('disabled', lock.disabled ? '' : undefined)
                  .class(buttonClasses.primary)
                  .on('click', CloudSheetMessage.PressedSend())
                  .children(lock.label),
                done,
              ]
            : model.session !== null
              ? [done]
              : [
                  h.button
                    .attr('type', 'button')
                    .attr('data-cloud-add', '')
                    .attr('disabled', model.busy !== '' ? '' : undefined)
                    .class(buttonClasses.primary)
                    .on('click', CloudSheetMessage.PressedAddLink())
                    .children('Add'),
                ]
        return h.div.attr('data-cloud-sheet', h.props.provider).children(
          popover.portal(h.dialog)?.children(
            popover.backdrop(h.div.class(anchoredPanel.layer)),
            popover.positioner(h.div).children(
              popover
                .popup(h.div.class(classes(anchoredPanel.popup, phoneTargets)))
                .attr('aria-labelledby', id('title'))
                .children(
                  h.div
                    .class(anchoredPanel.header)
                    .children(
                      h.button
                        .attr('type', 'button')
                        .attr('data-cloud-back', '')
                        .attr('aria-label', 'Back to Runs on')
                        .class(buttonClasses.iconSm)
                        .on('click', CloudSheetMessage.PressedBack())
                        .children(h.span.class(iconMasks.arrowLeft).attr('aria-hidden', 'true')),
                      h.h2.attr('id', id('title')).class(anchoredPanel.title).children(title),
                      h.button
                        .attr('type', 'button')
                        .attr('data-cloud-cancel', '')
                        .attr('aria-label', 'Close')
                        .class(buttonClasses.iconSm)
                        .on('click', CloudSheetMessage.PressedClose())
                        .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
                    ),
                  h.div.class(anchoredPanel.body).children(
                    ...body,
                    model.session !== null &&
                      h.div
                        .attr('data-cloud-recorded', model.session.id)
                        .class(styles.section)
                        .children(
                          row('Session', `${model.session.id} · ${model.session.state}`),
                          h.p.class(styles.note).children(model.session.next),
                          // An unsure session stays locked until a person says what the provider shows for it.
                          unsureSessionStates.has(model.session.state) &&
                            h.div
                              .attr('data-cloud-check', '')
                              .class(styles.section)
                              .children(
                                row('Check on OpenAI', 'Open the session, then say what it shows for the last message.'),
                                model.session.url !== null &&
                                  h.a
                                    .attr('href', model.session.url)
                                    .attr('target', '_blank')
                                    .attr('rel', 'noopener')
                                    .attr('data-cloud-session-link', '')
                                    .class(styles.link)
                                    .children('Open the session ↗'),
                                h.div.class(styles.section).children(
                                  ...(['running', 'ended', 'not-there'] as const).map(found =>
                                    h.button
                                      .attr('type', 'button')
                                      .attr('data-cloud-found', found)
                                      .attr('disabled', model.busy !== '' ? '' : undefined)
                                      .class(buttonClasses.secondary)
                                      .on('click', CloudSheetMessage.PressedCheck({ found }))
                                      .children(found === 'running' ? 'Still running' : found === 'ended' ? 'Ended' : 'Not there'),
                                  ),
                                ),
                              ),
                        ),
                    model.busy === 'planning' && h.p.class(styles.note).children('Reading the plan…'),
                    error,
                  ),
                  h.div.class(anchoredPanel.footer).children(...footer),
                ),
            ),
          ),
        )
      },
    })
  },
})

export const CloudSheetDialog = CloudSheetDialogNoDeps.pipe(
  Component.provide([PlanCodex.layer, SendCodex.layer, CheckSession.layer, AddClaude.layer, CopyPrompt.layer, LoadSetup.layer], { local: true }),
)
