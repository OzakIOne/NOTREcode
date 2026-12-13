import { type BrowserType, chromium, firefox, webkit } from '@playwright/test'
import { Effect } from 'effect'

/**
 * The engine every browser test launches: `NOTRECODE_BROWSER=chromium|webkit|firefox`, Chromium when it is unset, so one
 * suite runs on the other two without a test choosing (plans/17 AT4, RL3, SR2 —
 * `verification/src/checks/browser-engines.ts`). A value none of the three names is an error, not a silent Chromium run.
 */
const engines = new Map<string, BrowserType>([
  ['chromium', chromium],
  ['webkit', webkit],
  ['firefox', firefox],
])

const requestedEngine = globalThis.process?.env.NOTRECODE_BROWSER ?? 'chromium'

const chosenEngine = engines.get(requestedEngine)

if (chosenEngine === undefined) throw new Error(`NOTRECODE_BROWSER=${requestedEngine} is not one of chromium, webkit, firefox`)

/** The engine's name and the Playwright type it launches: a test that must know reads the name, never the env var. */
export const engine = { name: requestedEngine, type: chosenEngine }

/** The chosen engine, closed with the scope; `args` are the browser's own flags (`webmcpBrowser`, a host resolver rule). */
export const launchBrowser = (options: { readonly args?: ReadonlyArray<string> | undefined } = {}) =>
  Effect.acquireRelease(
    Effect.promise(() => engine.type.launch({ args: [...(options.args ?? [])] })),
    browser => Effect.promise(() => browser.close()),
  )
