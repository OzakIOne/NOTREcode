import { css } from '@notrecode/design/css'
import type { Html } from '@effect/ui/html'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { CommandLines } from '@notrecode/web-plugin/command-line'
import { stepTrail } from '@notrecode/web-plugin/step-trail'
import { Option, Schema } from 'effect'
import type { OnboardingStepStatus } from '../../contracts.ts'

const styles = {
  setup: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, maxWidth: '72ch' }),
  progress: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  step: css.class({
    display: 'flex',
    gap: 1,
    alignItems: 'flex-start',
    padding: 1,
    borderRadius: 'sm',
    color: 'fg-muted',
    // Where the reader is stands on a quiet surface, so the eye lands there first.
    '&[aria-current="step"]': { backgroundColor: 'bg-muted', color: 'fg', paddingBlock: 1.5 },
  }),
  mark: css.class({
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    height: '1.5em',
    fontSize: 'sm',
  }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 1, flex: '1 1 auto', minWidth: 0 }),
  title: css.class({ margin: 0, fontSize: 'sm', lineHeight: 'tight' }),
  current: css.class({ margin: 0, fontSize: 'sm', lineHeight: 'tight', fontWeight: 'semibold' }),
  note: css.class({ color: 'fg-muted', fontSize: 'sm', margin: 0, maxWidth: '65ch' }),
  command: css.class({
    minWidth: 0,
    maxWidth: '65ch',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderRadius: 'sm',
    backgroundColor: 'bg',
  }),
  code: css.class({ fontFamily: 'mono', fontSize: 'xs', color: 'fg', minWidth: 0, overflowWrap: 'anywhere', fontVariantLigatures: 'none' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
}

const SettingWrite = Schema.Struct({ key: Schema.NonEmptyString })

/** The setting a step's action writes (`config.set`), which its button opens Settings on; null for any other action. */
const settingOf = (step: OnboardingStepStatus): string | null =>
  step.action?.operation === 'config.set' ? Option.getOrNull(Option.map(Schema.decodeUnknownOption(SettingWrite)(step.action.input), write => write.key)) : null

/**
 * The plugin's own setup steps as an ordered list, and how far the reader is. The first step left to do is where they are
 * (a screen reader hears it): it alone says what to do, shows its command and what to know about it, so the page never asks
 * for everything at once. Its buttons are one row: what the step takes (open its setting, or copy its command), then the one
 * that looks again after the reader did it elsewhere. A step this machine cannot check says it too, because the reader can
 * still do it by hand. A done or skipped step and a later one keep their title. The setting of a later step waits for its
 * turn; a skipped step never gets one, so it keeps the button.
 */
const listOf = <M>(
  h: Html.H<M>,
  steps: ReadonlyArray<OnboardingStepStatus>,
  on: { readonly openSetting: (key: string) => M; readonly check: M; readonly checking: boolean },
) => {
  const open = steps.find(step => step.status === 'todo')
  return h.div.class(styles.setup).children(
    steps.length > 1 &&
      h.p
        .class(styles.progress)
        .attr('data-part', 'setup-progress')
        .children(open === undefined ? 'Nothing left to do' : `Step ${steps.indexOf(open) + 1} of ${steps.length}`),
    h.ol
      .class(styles.list)
      .attr('aria-label', 'setup steps')
      .children(
        ...steps.map(step => {
          const done = step.status === 'done' || step.status === 'skipped'
          const told = step === open || step.status === 'unavailable'
          const later = step.status === 'todo' && step !== open
          const opened = later ? null : settingOf(step)
          const copied = told ? step.command : null
          return h.li
            .key(step.id)
            .class(styles.step)
            .attr('data-step', step.id)
            .attr('data-state', done ? 'done' : step === open ? 'current' : 'todo')
            .attr('aria-current', step === open ? 'step' : undefined)
            .children(
              h.span.class(styles.mark).children(
                h.span
                  .class(done ? stepTrail.glyph.checked : step === open ? stepTrail.glyph.in_progress : stepTrail.glyph.pending)
                  .attr('role', 'img')
                  .attr('aria-label', done ? 'done' : step === open ? 'to do now' : 'to do'),
              ),
              h.div.class(styles.body).children(
                h.p.class(step === open ? styles.current : styles.title).children(step.title),
                told && h.p.class(styles.note).children(step.hint),
                told && step.command !== null && h.div.class(styles.command).children(h.code.class(styles.code).children(step.command)),
                told && step.note !== undefined && h.p.class(styles.note).attr('data-part', 'setup-note').children(step.note),
                (copied !== null || opened !== null || step === open) &&
                  h.div.class(styles.actions).children(
                    opened !== null &&
                      h.button
                        .attr('type', 'button')
                        .attr('data-setting', opened)
                        .class(step === open ? buttonClasses.primarySm : buttonClasses.secondarySm)
                        .on('click', on.openSetting(opened))
                        .children('Open this setting'),
                    copied !== null &&
                      CommandLines.copyButton(h, copied, step === open && opened === null ? buttonClasses.primarySm : buttonClasses.secondarySm),
                    step === open &&
                      h.button
                        .attr('type', 'button')
                        .attr('data-part', 'setup-check')
                        .disabled(on.checking)
                        .class(buttonClasses.secondarySm)
                        .on('click', on.check)
                        .children(on.checking ? 'Checking…' : 'Check again'),
                  ),
              ),
            )
        }),
      ),
  )
}

/** The steps one plugin declares, from the report `onboarding.status` answers for the whole installation. */
const stepsOf = (steps: ReadonlyArray<OnboardingStepStatus>, plugin: string): ReadonlyArray<OnboardingStepStatus> =>
  steps.filter(step => step.plugin === plugin)

/** Discover's setup section: the steps of one plugin, and the list that draws them. */
export class DiscoverSteps {
  static readonly list = listOf
  static readonly of = stepsOf
}
