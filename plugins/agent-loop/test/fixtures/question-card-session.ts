import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { builtCli, openSession } from '@notrecode/web-testing'

/** The helpers the To answer line's browser test shares: one scripted agent that asks, one installation to open in a real browser. */

const asked = 'Ship the release?'
/** The form that answers it, on the message box. */
export const form = '[data-part="composer-dock"] [data-question="open"]'
const script = JSON.stringify([
  // Choice-only questions (no typed answer): the only way the agent loop stores `allowCustom: false` for a turn's question.
  // The phone's has its own text, since an open question with the same text in another thread is found again, not asked.
  {
    match: 'Ask choice only for phone',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question: 'Which store on the phone?',
              header: 'Store',
              options: [{ label: 'Memory' }, { label: 'Disk' }],
              allowCustom: false,
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask choice only for phone', text: ['Noted the phone choice.'] },
  {
    match: 'Ask choice only',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question: 'Which database?',
              header: 'Database',
              options: [{ label: 'SQLite' }, { label: 'Postgres' }],
              allowCustom: false,
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask choice only', text: ['Noted the choice.'] },
  // The phone's copies come first (`includes` matches the desktop's text too) and ask their own text: an open question with the
  // same text in another thread is found again, not asked anew.
  {
    match: 'Ask full access for phone',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question:
                'Full access on the phone: which actions should still wait for you, even when an agent runs in full access? Everything else will run and send you a notice with an undo.',
              header: 'Full access',
              multiSelect: true,
              allowCustom: false,
              options: [
                { label: 'Delete files', description: 'Removes files from the project.', recommended: true },
                { label: 'Push to a remote', description: 'Sends commits to a shared repository.' },
                { label: 'Spend money', description: 'Starts a paid service or a purchase.' },
                { label: 'Change permissions', description: 'Grants access to another account or tool.' },
              ],
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask full access for phone', text: ['Noted the phone access choice.'] },
  {
    match: 'Ask typed answer for phone',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question: 'Which database should the phone app use?',
              header: 'Database',
              options: [
                { label: 'SQLite', description: 'A file next to the app.' },
                { label: 'Postgres', description: 'A server with replicas.' },
              ],
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask typed answer for phone', text: ['Noted the phone database.'] },
  // The owner's docked card (dock bottom, the question's own ask): choices with descriptions, one recommended, and the typed
  // answer box under them, so Skip and Submit sit at the card's foot above the rows of the dock. The phone copy comes first.
  {
    match: 'Ask docked access for phone',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question:
                'Docked access on the phone: which actions should still wait for you, even when an agent runs in full access? Everything else will run and send you a notice with an undo.',
              header: 'Full access',
              multiSelect: true,
              options: [
                { label: 'Delete files', description: 'Removes files from the project.', recommended: true },
                { label: 'Push to a remote', description: 'Sends commits to a shared repository.' },
                { label: 'Spend money', description: 'Starts a paid service or a purchase.' },
                { label: 'Change permissions', description: 'Grants access to another account or tool.' },
              ],
              wait: false,
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask docked access for phone', text: ['Noted the phone docked access choice.'] },
  { match: 'Ask docked access for phone', text: ['The question waits for you in the dock.'] },
  {
    match: 'Ask docked access(?! for phone)',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question:
                'Docked access: which actions should still wait for you, even when an agent runs in full access? Everything else will run and send you a notice with an undo.',
              header: 'Full access',
              multiSelect: true,
              options: [
                { label: 'Delete files', description: 'Removes files from the project.', recommended: true },
                { label: 'Push to a remote', description: 'Sends commits to a shared repository.' },
                { label: 'Spend money', description: 'Starts a paid service or a purchase.' },
                { label: 'Change permissions', description: 'Grants access to another account or tool.' },
              ],
              wait: false,
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask docked access(?! for phone)', text: ['Noted the docked access choice.'] },
  { match: 'Ask docked access(?! for phone)', text: ['The question waits for you in the dock.'] },
  // A header, a long question text, several choices with descriptions and one recommended: the question text must show under the header.
  {
    match: 'Ask full access',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question:
                'Full access: which actions should still wait for you, even when an agent runs in full access? Everything else will run and send you a notice with an undo.',
              header: 'Full access',
              multiSelect: true,
              allowCustom: false,
              options: [
                { label: 'Delete files', description: 'Removes files from the project.', recommended: true },
                { label: 'Push to a remote', description: 'Sends commits to a shared repository.' },
                { label: 'Spend money', description: 'Starts a paid service or a purchase.' },
                { label: 'Change permissions', description: 'Grants access to another account or tool.' },
              ],
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask full access', text: ['Noted the access choice.'] },
  // Choices and a typed answer (the default): the answer box, its attach control and the foot row with Skip and Submit.
  {
    match: 'Ask typed answer',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question: 'Which database should the app use?',
              header: 'Database',
              options: [
                { label: 'SQLite', description: 'A file next to the app.' },
                { label: 'Postgres', description: 'A server with replicas.' },
              ],
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask typed answer', text: ['Noted the database.'] },
  {
    match: 'Ask me',
    toolCalls: [
      {
        name: 'questions_ask',
        params: {
          questions: [
            {
              question: asked,
              options: [
                { label: 'Yes', preview: '<p id="v">Ship it</p>' },
                { label: 'No', preview: '<p>Wait for the review</p>' },
              ],
              allowCustom: true,
            },
          ],
        },
      },
    ],
  },
  { match: 'Ask me', text: ['Noted the answer.'] },
])

/**
 * The dev app's one agent may call the demo tool and the goal tools; the ask-the-user tool is not among them, so a
 * scripted turn cannot ask a question until this session's agent gains it. `agent-loop.agents` is the product's own
 * setting for that, and the running app re-reads the config as its next generation — no dev-only switch is needed.
 */
const agentTools = '[{"id":"default","tools":["questions.ask"]}]'

/** One `notre` command on the session's home: the same installation the browser drives. */
const notre = (options: { readonly home: string; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const cli = yield* builtCli
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cli, ...options.args], {
            cwd: options.home,
            env: { HOME: options.home, NOTRECODE_HOME: options.home },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        const [code, stdout, stderr] = yield* Effect.all(
          [handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString), handle.stderr.pipe(Stream.decodeText, Stream.mkString)],
          { concurrency: 'unbounded' },
        )

        return { code: Number(code), stdout, stderr }
      }),
    )
  })

/** A command that must work: anything else is the environment, not the behavior under test. */
const works = (options: { readonly home: string; readonly args: ReadonlyArray<string> }) =>
  Effect.flatMap(notre(options), result =>
    result.code === 0
      ? Effect.succeed(result.stdout)
      : Effect.die(new Error(`notre ${options.args.join(' ')} exited ${result.code}: ${result.stdout}${result.stderr}`)),
  )

/** Executable `claude` on `PATH`, answering from the plugin's own fake (`fake-ask-cli.mjs`): never a real provider CLI. */
const claudeShim = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    const fixture = path.join(import.meta.dirname, 'fake-ask-cli.mjs')
    const file = path.join(directory, 'claude')
    yield* fs.writeFileString(file, `#!/bin/sh\nexec '${process.execPath}' '${fixture}' "$@"\n`)
    yield* fs.chmod(file, 0o755)
  })

export const meta = (page: Page, name: string) =>
  Effect.map(
    Effect.promise(() => page.locator(`meta[name="${name}"]`).getAttribute('content')),
    value => value ?? '',
  )

/** One operation over the process's own transport, answered as text; a non-200 is the test's own failure. */
export const invoke = (options: { readonly server: string; readonly token: string; readonly operation: string; readonly input: Schema.Json }) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(`${options.server}/invoke/${options.operation}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(options.input),
      }),
    )
    const body = yield* Effect.tryPromise(() => response.text())
    if (response.status !== 200) return yield* Effect.die(new Error(`${options.operation} answered ${response.status}: ${body}`))

    return body
  })

export const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
export const Started = Schema.fromJsonString(Schema.Struct({ runId: Schema.String, state: Schema.String }))

/** Waits up to a minute for a text a CLI turn posts once its answers come back. */
export const waitText = (page: Page, selector: string, text: string) =>
  Effect.promise(() => page.locator(selector, { hasText: text }).waitFor({ state: 'visible', timeout: 60_000 }))

/**
 * A scratch installation with the scripted agent, the agent-loop tools set, and a second thread to switch to. Each test
 * opens its own session through this; the caller's scope owns the scratch directory.
 */
export const openQuestionCard = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-web-question-card-' })
  const shims = path.join(scratch, 'bin')
  const loginHome = path.join(scratch, 'login')
  const project = path.join(scratch, 'project')
  yield* fs.makeDirectory(path.join(loginHome, '.claude'), { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  yield* claudeShim(shims)
  // A layout measurement (a phone's room for a question) needs a drawn page, so this session opens a real browser.
  const session = yield* openSession(script, {
    devArgs: ['--project', project],
    env: {
      HOME: loginHome,
      PATH: `${shims}:${process.env.PATH ?? ''}`,
      CLAUDE_CONFIG_DIR: path.join(loginHome, '.claude'),
      NOTRECODE_WEB_ENABLE: 'agent-runtimes',
      NOTRECODE_WEB_OWNER: '1',
    },
  })
  yield* works({ home: session.home, args: ['config', 'set', 'agent-loop.agents', agentTools] })
  yield* works({ home: session.home, args: ['threads', 'new', 'Other thread'] })

  return session
})
