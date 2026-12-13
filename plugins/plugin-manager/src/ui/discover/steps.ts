import type { GuidedStep } from './view.ts'
import type { OnboardingStepStatus } from '../../contracts.ts'

/**
 * The plugin's own setup steps as the shared guided list draws them: a done step is done, the first step left to do is
 * where the reader is, a skipped step never asks again (so it reads done), and a step this machine cannot check reads as
 * still ahead because the reader can still do it by hand.
 */
const guidedStepsOf = (steps: ReadonlyArray<OnboardingStepStatus>): ReadonlyArray<GuidedStep> => {
  const open = steps.find(step => step.status === 'todo')
  return steps.map(step => ({
    id: step.id,
    title: step.title,
    detail: step.command === null ? step.hint : `${step.hint} (${step.command})`,
    state: step.status === 'done' || step.status === 'skipped' ? 'done' : step === open ? 'current' : 'todo',
  }))
}

/** The steps one plugin declares, from the report `onboarding.status` answers for the whole installation. */
const stepsOf = (steps: ReadonlyArray<OnboardingStepStatus>, plugin: string): ReadonlyArray<OnboardingStepStatus> =>
  steps.filter(step => step.plugin === plugin)

/** Discover's setup section: the steps of one plugin, and how the shared guided list draws them. */
export class DiscoverSteps {
  static readonly guided = guidedStepsOf
  static readonly of = stepsOf
}
