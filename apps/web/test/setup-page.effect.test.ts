// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { OnboardingReport, OnboardingStepStatus } from '@notrecode/plugin-manager/contracts'
import { themeCatalog } from '@notrecode/themes'
import { Effect } from 'effect'
import {
  LeaveSetup,
  LoadOnboarding,
  OnboardingMessage,
  OnboardingNoDeps,
  PlaceSetupScreen,
  ResumeSetup,
  RunOnboardingAction,
  SaveSetupTheme,
  SkipOnboardingStep,
} from '../src/web/views/onboarding-component.ts'
import { ThemeCards } from '@notrecode/themes/theme-cards'

/**
 * The full-page setup flow (`?setup`, owner round 34 item 12; Raycast's and Linear's first run): the first-run card's
 * steps one per screen, with the page's welcome, theme and closing screens around them, a progress bar, Back, Skip and
 * the arrow keys. It reads and writes through the same `onboarding.*` steps as `notre setup`.
 */

const step = (over: Partial<OnboardingStepStatus> & Pick<OnboardingStepStatus, 'plugin' | 'id' | 'title'>): OnboardingStepStatus => ({
  status: 'todo',
  optional: false,
  unattended: 'run',
  hint: `${over.title} hint.`,
  command: null,
  action: null,
  ...over,
})

const given: OnboardingReport = {
  complete: false,
  steps: [
    step({ plugin: 'harness', id: 'trust', title: 'Trust this project', status: 'done' }),
    step({ plugin: 'ai-accounts', id: 'adopt-logins', title: 'Use the CLI logins already on this machine', optional: true }),
    step({
      plugin: 'harness',
      id: 'model-source',
      title: 'Connect a model',
      action: { operation: 'accounts.adopt', input: {}, label: 'Adopt logins', prompts: [] },
    }),
    step({
      plugin: 'harness',
      id: 'approvals',
      title: 'Choose what agents may do unasked',
      action: {
        operation: 'config.set',
        input: { key: 'approvals.mode', value: '{{mode}}' },
        label: 'Set approvals',
        prompts: [{ key: 'mode', label: 'Approval mode', default: 'ask', choices: ['ask', 'auto-edit', 'full-access'], multiple: false, labels: [] }],
      },
    }),
    step({
      plugin: 'harness',
      id: 'first-thread',
      title: 'Explain this repo',
      optional: true,
      action: {
        operation: 'onboarding.explainRepo',
        input: { route: '{{account}}' },
        label: 'Explain this repo',
        prompts: [
          {
            key: 'account',
            label: 'Answered by',
            default: 'claude-code',
            choices: ['claude-code', 'codex'],
            multiple: false,
            labels: [
              { value: 'claude-code', label: 'Claude Code', detail: "Work · its CLI's own model, no cost per call" },
              { value: 'codex', label: 'Codex', detail: "Perso · its CLI's own model, no cost per call" },
            ],
          },
        ],
      },
    }),
  ],
}

const button = (name: string | RegExp) => HtmlLocator.role('button', { name })
const title = Locator.attr('id', 'setup-title')
const page = Locator.attr('id', 'setup-page')

const opened = (screen: string) => HtmlScene.make(OnboardingNoDeps, { report: JSON.stringify(given), page: true, screen })

describe('the setup page', () => {
  it.effect('scene: the step body scrolls and the footer stays outside it, so Back and Continue are always reachable (r84)', () =>
    Effect.gen(function* () {
      const s = yield* opened('accounts')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .expect(Locator.attr('id', 'setup-step'))
        .toExist()
        .expect(Locator.attr('data-setup-foot'))
        .toExist()
        .expect(button('Continue'))
        .toExist()
        .expect(Locator.attr('id', 'setup-step'))
        .toHaveText(/Connect your AI accounts/u)
    }),
  )

  it.effect('scene: welcome with one button and the progress bar, then theme; the arrow keys move both ways', () =>
    Effect.gen(function* () {
      const s = yield* opened('')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .expect(title)
        .toHaveText('Welcome to NOTREcode')
        // One segment per screen: welcome, theme, accounts, project, approvals, the first task, done.
        .expect(Locator.attr('data-setup-segment'))
        .toHaveCount(7)
        .expect(Locator.attr('id', 'setup-position'))
        .toHaveText('1 of 7')
        .click(button('Get started'))
        .expectExact(PlaceSetupScreen.make({ screen: 'theme' }))
        .resolve(PlaceSetupScreen, OnboardingMessage.Placed())
        .expect(title)
        .toHaveText('Choose your theme')
        .keydown(page, 'ArrowLeft')
        .expectExact(PlaceSetupScreen.make({ screen: 'welcome' }))
        .resolve(PlaceSetupScreen, OnboardingMessage.Placed())
        .keydown(page, 'ArrowRight')
        .expectExact(PlaceSetupScreen.make({ screen: 'theme' }))
        .resolve(PlaceSetupScreen, OnboardingMessage.Placed())
        .expect(title)
        .toHaveText('Choose your theme')
    }),
  )

  it.effect('scene: a theme card repaints and saves web.theme, and shows itself picked', () =>
    Effect.gen(function* () {
      const s = yield* opened('theme')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .click(button(/^Dark/u))
        .expectExact(SaveSetupTheme.make({ mode: 'dark' }))
        .resolve(SaveSetupTheme, OnboardingMessage.ThemeSaved({ mode: 'dark' }))
        .expect(button(/^Dark/u))
        .toHaveAttribute('aria-pressed', 'true')
    }),
  )

  it.effect('scene: the theme screen offers every theme as a card with its own picture; picking one paints and saves it (owner round 37)', () =>
    Effect.gen(function* () {
      const s = yield* opened('theme')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given, themes: ThemeCards.of(themeCatalog) }))
        .expect(Locator.attr('data-theme-name', 'koi-mosaic'))
        .toExist()
        .expect(Locator.attr('data-theme-scene', 'koi-pond'))
        .toExist()
        .expect(Locator.attr('data-theme-animated'))
        .toExist()
        .click(Locator.attr('data-theme-name', 'koi-pond'))
        .expectExact(SaveSetupTheme.make({ name: 'koi-pond' }))
        .resolve(SaveSetupTheme, OnboardingMessage.ThemeSaved({ mode: 'system' }))
        .expect(Locator.attr('data-theme-name', 'koi-pond'))
        .toHaveAttribute('aria-checked', 'true')
    }),
  )

  it.effect('scene: the accounts screen draws the Accounts view; Skip leaves each step left to do and moves on', () =>
    Effect.gen(function* () {
      const s = yield* opened('accounts')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .expect(title)
        .toHaveText('Connect your AI accounts')
        .expect(Locator.attr('data-inline-accounts', 'setup'))
        .toExist()
        .click(button('Skip'))
        .expectExact(
          SkipOnboardingStep.make({ plugin: 'ai-accounts', step: 'adopt-logins', skipped: true }),
          SkipOnboardingStep.make({ plugin: 'harness', step: 'model-source', skipped: true }),
          PlaceSetupScreen.make({ screen: 'project' }),
        )
        .resolve(PlaceSetupScreen, OnboardingMessage.Placed())
        .resolve(SkipOnboardingStep, OnboardingMessage.Done())
        .resolve(SkipOnboardingStep, OnboardingMessage.Done())
        .resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .expect(title)
        .toHaveText('Choose a project')
    }),
  )

  it.effect('scene: a step screen has one action: it runs the step with the answer, the call the card and notre setup make, then moves on', () =>
    Effect.gen(function* () {
      const s = yield* opened('harness/approvals')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .expect(title)
        .toHaveText('Choose what agents may do unasked')
        .expect(button('Continue'))
        .toBeAbsent()
        .click(button('Set approvals and continue'))
        .expectExact(RunOnboardingAction.make({ operation: 'config.set', input: { key: 'approvals.mode', value: 'ask' } }))
        .resolve(RunOnboardingAction, OnboardingMessage.ActionDone({ output: null }))
        .expectExact(LoadOnboarding.make(), PlaceSetupScreen.make({ screen: 'thread' }))
        .resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .resolve(PlaceSetupScreen, OnboardingMessage.Placed())
    }),
  )

  it.effect('scene: Explain this repo runs on the account picked, and the closing screen opens its answer (owner round 37)', () =>
    Effect.gen(function* () {
      const s = yield* opened('thread')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .expect(title)
        .toHaveText('Explain this repo')
        .expect(Locator.attr('data-choice', 'codex'))
        .toExist()
        .click(Locator.attr('id', 'onboarding-harness-first-thread-account-codex'))
        .click(button('Explain this repo'))
        .expectExact(RunOnboardingAction.make({ operation: 'onboarding.explainRepo', input: { route: 'codex' } }))
        .resolve(RunOnboardingAction, OnboardingMessage.ActionDone({ output: { id: 'thread-1', title: 'Explain this repo', runId: 'run-1' } }))
        .expectExact(LoadOnboarding.make(), PlaceSetupScreen.make({ screen: 'done' }))
        .resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .resolve(PlaceSetupScreen, OnboardingMessage.Placed())
        .expect(title)
        .toHaveText('You’re all set')
        .click(button('See the answer'))
        .expectExact(LeaveSetup.make({ thread: 'thread-1', screen: '' }))
        .resolve(LeaveSetup, OnboardingMessage.Placed())
    }),
  )

  /** The recommended plugins with two of them, both ticked by default (Raycast's onboarding list). */
  const withPlugins: OnboardingReport = {
    ...given,
    steps: [
      ...given.steps.slice(0, -1),
      step({
        plugin: 'harness',
        id: 'recommended-plugins',
        title: 'Recommended plugins',
        optional: true,
        action: {
          operation: 'plugins.applyRecommended',
          input: { ids: '{{plugins}}' },
          label: 'Enable',
          prompts: [
            {
              key: 'plugins',
              label: 'Recommended plugins',
              default: 'agent-browser,whiteboard',
              choices: ['agent-browser', 'whiteboard'],
              multiple: true,
              labels: [
                { value: 'agent-browser', label: 'Browser', detail: null },
                { value: 'whiteboard', label: 'Whiteboard', detail: null },
              ],
            },
          ],
        },
      }),
      ...given.steps.slice(-1),
    ],
  }

  it.effect('scene: recommended plugins have one action, Enable N and continue, which enables the ticked ones then moves on (owner round 37)', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OnboardingNoDeps, { report: JSON.stringify(withPlugins), page: true, screen: 'plugins' })
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: withPlugins }))
        .expect(button('Continue'))
        .toBeAbsent()
        .expect(button('Enable'))
        .toBeAbsent()
        .click(Locator.attr('id', 'onboarding-harness-recommended-plugins-plugins-whiteboard'))
        .expect(button('Enable 1 plugin and continue'))
        .toHaveAttribute('data-setup-primary', '')
        .click(button('Enable 1 plugin and continue'))
        .expectExact(RunOnboardingAction.make({ operation: 'plugins.applyRecommended', input: { ids: 'agent-browser' } }))
        .resolve(RunOnboardingAction, OnboardingMessage.ActionDone({ output: null }))
        .expectExact(LoadOnboarding.make(), PlaceSetupScreen.make({ screen: 'thread' }))
        .resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: withPlugins }))
        .resolve(PlaceSetupScreen, OnboardingMessage.Placed())
        .expect(title)
        .toHaveText('Explain this repo')
    }),
  )

  it.effect('scene: Skip on the recommended plugins enables none and moves on', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OnboardingNoDeps, { report: JSON.stringify(withPlugins), page: true, screen: 'plugins' })
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: withPlugins }))
        .click(button('Skip — keep them off'))
        .expectExact(SkipOnboardingStep.make({ plugin: 'harness', step: 'recommended-plugins', skipped: true }), PlaceSetupScreen.make({ screen: 'thread' }))
        .resolve(PlaceSetupScreen, OnboardingMessage.Placed())
        .resolve(SkipOnboardingStep, OnboardingMessage.Done())
        .resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: withPlugins }))
    }),
  )

  it.effect('scene: Finish later leaves for the app from any screen, keeping the place it left (owner round 37)', () =>
    Effect.gen(function* () {
      const s = yield* opened('theme')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .click(button('Finish later'))
        .expectExact(LeaveSetup.make({ thread: '', screen: 'theme' }))
        .resolve(LeaveSetup, OnboardingMessage.Placed())
    }),
  )

  it.effect('scene: returning opens where the person left, and re-checks the accounts first (owner round 37)', () =>
    Effect.gen(function* () {
      const left: OnboardingReport = { ...given, resume: { screen: 'harness/approvals', savedAt: 1 } }
      const s = yield* opened('')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: left }))
        .expectExact(ResumeSetup.make({ screen: 'harness/approvals' }))
        .expect(title)
        .toHaveText('Choose what agents may do unasked')
        .resolve(ResumeSetup, OnboardingMessage.Done())
        .resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: left }))
        // Once resumed, a reload of the report never moves the person again.
        .expect(title)
        .toHaveText('Choose what agents may do unasked')
    }),
  )

  it.effect('scene: an address that names a screen wins over the saved place', () =>
    Effect.gen(function* () {
      const s = yield* opened('theme')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: { ...given, resume: { screen: 'harness/approvals', savedAt: 1 } } }))
        .expect(title)
        .toHaveText('Choose your theme')
    }),
  )

  it.effect('scene: the closing screen finishes setup, which forgets the place', () =>
    Effect.gen(function* () {
      const s = yield* opened('done')
      s.resolve(LoadOnboarding, OnboardingMessage.Loaded({ report: given }))
        .expect(button('Finish later'))
        .toBeAbsent()
        .click(button('Open NOTREcode'))
        .expectExact(LeaveSetup.make({ thread: '', screen: '' }))
        .resolve(LeaveSetup, OnboardingMessage.Placed())
    }),
  )
})
