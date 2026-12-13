import { chromium } from '@playwright/test'
import { Config, Deferred, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

/**
 * The browser binary a no-Playwright test starts: `NOTRECODE_CHROME` (a desktop Google Chrome, say), else the Chromium
 * Playwright installed, else its headless shell of the same revision (a CI host installs only that one). Only the path
 * is read from Playwright; nothing drives the browser through it.
 */
export const chromeExecutable = Effect.gen(function* () {
  const chosen = yield* Config.option(Config.String('NOTRECODE_CHROME'))
  if (Option.isSome(chosen)) return chosen.value
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const full = chromium.executablePath()
  if (yield* fs.exists(full)) return full
  const parts = full.split(/[\\/]/u)
  const at = parts.findIndex(part => part.startsWith('chromium-'))
  const shellRoot = path.join(path.sep, ...parts.slice(0, at), (parts[at] ?? '').replace('chromium-', 'chromium_headless_shell-'))
  const build = (yield* fs.readDirectory(shellRoot).pipe(Effect.orElseSucceed(() => []))).find(entry => entry.startsWith('chrome-headless-shell-'))
  if (at < 0 || build === undefined)
    return yield* Effect.die(
      new Error(`no Chromium at ${full} nor a headless shell in ${shellRoot}: run pnpm exec playwright install chromium, or set NOTRECODE_CHROME`),
    )

  return path.join(shellRoot, build, 'chrome-headless-shell')
})

/**
 * Starts Chrome directly, headless, on a throwaway profile and a loopback DevTools port Chrome picks itself, and answers
 * the endpoint `@notrecode/webmcp/devtools` attaches to. The process is this scope's: closing it kills Chrome, and the
 * caller's scoped directory takes the profile. `--use-mock-keychain` and `--password-store=basic` keep a macOS Chrome
 * from asking the login keychain.
 */
export const launchChrome = (options: { readonly executable: string; readonly profile: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const child = yield* ChildProcess.make(
      options.executable,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${options.profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--use-mock-keychain',
        '--password-store=basic',
        ...options.args,
        'about:blank',
      ],
      { killSignal: 'SIGKILL' },
    )
    const listening = yield* Deferred.make<string>()
    // Chrome names its DevTools socket on stderr; the rest of its stderr is drained, so a full pipe never stalls it.
    yield* child.stderr.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line => {
        const found = /^DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//u.exec(line)
        return found?.[1] === undefined ? Effect.void : Deferred.succeed(listening, found[1])
      }),
      Effect.forkScoped,
    )
    const port = yield* Deferred.await(listening).pipe(
      Effect.timeout('30 seconds'),
      Effect.catchTag('TimeoutError', () => Effect.die(new Error(`${options.executable} printed no "DevTools listening" line in 30 s`))),
    )

    return { endpoint: `http://127.0.0.1:${port}` }
  }).pipe(Effect.withSpan('chrome launch'))
