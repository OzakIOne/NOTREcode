import { redactText } from '@notrecode/runtime-contracts/redaction'
import type { Page } from '@playwright/test'
import { Cause, Console, Effect, type Schema } from 'effect'
import { inject } from 'vitest'
import { pageLogs } from './see.ts'

/** One operation a failed session calls. With `threadField` it is asked once per shown thread, whose id goes in that field of the input. */
export interface FailureRead {
  readonly operation: string
  readonly input: Readonly<Record<string, Schema.Json>>
  readonly threadField?: string
}

declare module 'vitest' {
  interface ProvidedContext {
    /** What a failed session reads from its server, from the run's `globalSetup` (`served-bundle-global.ts`); a run without it prints pages and output only. */
    readonly failureReads: ReadonlyArray<FailureRead> | undefined
  }
}

/** The longest one read may take: a server or a page that hangs must not hold the end of its session. */
const readTimeout = 5_000
/** The most characters of one part that are printed, its newest ones. */
const partLength = 6_000
/** The fleet's log viewer cuts a longer line. */
const lineLength = 300

const lines = (text: string) => text.split('\n').flatMap(line => line.match(new RegExp(`.{1,${String(lineLength)}}`, 'gu')) ?? [])

/** A cookie header's value: the shared redactor knows tokens and keys, not a session's cookie. */
const cookies = /((?:set-)?cookie["']?\s*[:=]\s*)[^\n]+/giu

/**
 * What of a text may be printed: a fleet run keeps its log for everyone who can reach the host. Tokens, keys, passwords
 * and cookies are covered by their shape, and the values `environment` holds under a secret's name wherever they appear.
 */
export const printable = (text: string, environment: Readonly<Record<string, string | undefined>>) =>
  redactText(
    text.replace(cookies, '$1[REDACTED:cookie]'),
    Object.entries(environment).flatMap(([name, value]) =>
      value !== undefined && /token|key|secret|password|cookie|auth|credential/iu.test(name) ? [value] : [],
    ),
  ).text

/** One part's text, or why it could not be read: a part that fails never hides the others, nor the test's own error. */
const part = (title: string, read: Effect.Effect<string>) =>
  read.pipe(
    Effect.timeoutOrElse({ duration: readTimeout, orElse: () => Effect.succeed('no answer in time') }),
    Effect.catchCause(cause => Effect.succeed(`unreadable: ${Cause.pretty(cause)}`)),
    // Covered before it is cut, so no half of a token is left at the cut.
    Effect.map(text => printable(text, globalThis.process.env)),
    Effect.map(text => [`-- ${printable(title, globalThis.process.env)}`, ...lines(text.length > partLength ? `…${text.slice(-partLength)}` : text)]),
  )

/**
 * Prints what a failed browser session leaves behind, before its home is removed: the text, errors and failed requests of
 * each open page, what the run's `failureReads` answer, and the server's last output lines. It goes to the test's own output, which a fleet run keeps and `test:remote -- log <id>`
 * reads, without tokens, cookies or keys.
 */
export const printFailureRecord = Effect.fn('failed browser session record')(function* (options: {
  readonly pages: ReadonlyArray<Page>
  /** The server's last output lines. */
  readonly output: ReadonlyArray<string>
  readonly invoke: (operation: string, input: Schema.Json) => Effect.Effect<Schema.Json>
}) {
  const threads = new Set(options.pages.flatMap(page => new URL(page.url()).searchParams.get('thread') ?? []))
  const read = (operation: string, input: Schema.Json) =>
    part(
      operation,
      Effect.map(options.invoke(operation, input), answer => JSON.stringify(answer)),
    )
  const parts = yield* Effect.all(
    [
      ...options.pages.flatMap(page => [
        part(
          `page ${page.url()}`,
          Effect.promise(() => page.locator('body').innerText({ timeout: readTimeout })),
        ),
        part(
          'page errors and failed requests',
          Effect.sync(() => JSON.stringify(pageLogs.get(page) ?? {})),
        ),
      ]),
      ...(inject('failureReads') ?? []).flatMap(({ operation, input, threadField }) =>
        threadField === undefined ? [read(operation, input)] : [...threads].map(thread => read(operation, { ...input, [threadField]: thread })),
      ),
      part(
        'server output',
        Effect.sync(() => options.output.join('\n')),
      ),
    ],
    { concurrency: 'unbounded' },
  )
  yield* Console.error(['the browser session failed; what it left:', ...parts.flat()].join('\n'))
})
