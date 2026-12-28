import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { expect } from 'vitest'
import { TestSelectCore } from '../src/test-select.ts'

/**
 * The over-selection causes the 2026-12-13 research fold showed (637 unit files for a docs move, owner: most are not
 * needed), each as one call of the shipped `answer` on an in-memory record, sources and trace:
 *
 * 1. a reader mark matched through any loaded module: `plugins/plugin-manager/src/templates/provider/index.ts` spells
 *    `README.md`, `'plugins'` and `import.meta.url` to scaffold a plugin, 299 unit files load it, so every plugin README
 *    edit selected all 299 (341 of the 637 were selected by marks alone);
 * 2. the quarantine tooling's tests ran on every change, not only on a quarantine edit;
 * 3. a data path no trace names selected its whole workspace package (24 files for one allowlist JSON).
 */

const root = '/checkout'

const sources = new Map([
  // Loaded by many tests; spells a README and the plugins folder to write a scaffold, reads nothing of the checkout.
  [
    'plugins/manager/src/template.ts',
    `const dir = new URL('.', import.meta.url)\nexport const files = { 'README.md': '# x', 'plugins/x/package.json': '{}' }\n`,
  ],
  ['plugins/manager/test/boot.test.ts', `import { files } from '../src/template.ts'\n`],
  ['plugins/manager/test/other.test.ts', `import { files } from '../src/template.ts'\n`],
  // Finds the package's modules by a folder glob, which Vite lists where no trace sees it.
  ['plugins/manager/test/glob.test.ts', `import { files } from '../src/template.ts'\nexport const all = import.meta.glob('../src/*.ts')\n`],
  // A check that spawns a child which reads every plugin README: the trace cannot see the child's reads.
  [
    'tooling/readmes/test/readmes.test.ts',
    `import { ChildProcess } from 'effect/process'\nconst plugins = new URL('../../../plugins/', import.meta.url)\nconst readme = 'README.md'\nChildProcess.make('cat', [readme])\n`,
  ],
  ['tooling/quarantine/test/entries.test.ts', `export {}\n`],
  // The allowlist's own reader names it; the rest of the package does not.
  ['plugins/checks/test/old-name.test.ts', `const allow = new URL('./old-name-allowlist.json', import.meta.url)\n`],
  ['plugins/checks/test/unrelated.test.ts', `export {}\n`],
  // Spawns its server, and cites a plan in a doc comment: the comment reads nothing.
  [
    'apps/cli/src/attach.ts',
    `/** The terminal half of the shared server (plans/03-harness.md). */\nimport { ChildProcess } from 'effect/process'\nexport const entry = new URL('../main.ts', import.meta.url)\nChildProcess.make('node', [entry.pathname])\n`,
  ],
  ['apps/cli/test/bundle-ascii.test.ts', `import { rolldown } from 'rolldown'\n`],
  ['apps/cli/test/attach.test.ts', `import { entry } from '../src/attach.ts'\n`],
  // Names the page's entry for a bundler it starts only when asked to serve.
  [
    'apps/web/src/server/page.ts',
    `import { createServer } from 'vite'\nexport const page = () => createServer({ root: new URL('../..', import.meta.url).pathname, warmup: ['./src/web/entry.ts'] })\n`,
  ],
  ['apps/web/test/loads.test.ts', `import { page } from '../src/server/page.ts'\n`],
  ['apps/web/test/serves.test.ts', `import { page } from '../src/server/page.ts'\npage()\n`],
  // Starts nothing on the recorded run, and names the entry itself.
  ['apps/web/test/names.test.ts', `import { ChildProcess } from 'effect/process'\nconst entry = new URL('../src/web/entry.ts', import.meta.url)\n`],
  ['verification/src/scratch.ts', `export const scratch = 1\n`],
  ['verification/test/scratch.test.ts', `import { scratch } from '../src/scratch.ts'\n`],
])

const modules = [...sources.keys()]
const index = (file: string) => modules.indexOf(file)
const record = JSON.stringify({
  projects: {
    unit: {
      modules,
      files: Object.fromEntries(
        modules
          .filter(file => file.endsWith('.test.ts'))
          .map(file => [
            file,
            {
              deps: [
                index(file),
                ...(file.startsWith('plugins/manager/')
                  ? [index('plugins/manager/src/template.ts')]
                  : file.startsWith('apps/cli/')
                    ? [index('apps/cli/src/attach.ts')]
                    : file === 'apps/web/test/loads.test.ts' || file === 'apps/web/test/serves.test.ts'
                      ? [index('apps/web/src/server/page.ts')]
                      : file.startsWith('verification/')
                        ? [index('verification/src/scratch.ts')]
                        : []),
              ],
            },
          ]),
      ),
    },
  },
})

const complete = new Set(['apps/web/test/loads.test.ts', 'apps/web/test/names.test.ts'])

/** One file read the page's entry in sight, so the trace knows the path. */
const read = new Map([['verification/test/scratch.test.ts', ['apps/web/src/web/entry.ts']]])

/** A trace in which no unit file read anything else the cases change. */
const emptyTrace = Option.some(
  JSON.stringify({
    version: 1,
    files: Object.fromEntries(
      modules
        .filter(file => file.endsWith('.test.ts'))
        .map(file => [file, { read: read.get(file) ?? [], listed: [], probed: [], complete: complete.has(file) }]),
    ),
  }),
)

const answerFor = (input: { readonly path: string; readonly status?: string; readonly traced: boolean; readonly lockfile?: string }) =>
  Effect.gen(function* () {
    const records = yield* TestSelectCore.foldRecords({ cwd: root, texts: [record] })
    const universe = modules.filter(file => file.endsWith('.test.ts'))
    const text = (file: string) => Effect.succeed(sources.get(file.slice(root.length + 1)) ?? '')
    const lock = input.lockfile ?? "lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n\n  plugins/checks: {}\n\n  plugins/manager: {}\n"
    const side = (file: string) => Effect.succeed(file === 'pnpm-lock.yaml' ? Option.some(lock) : Option.some(`${file} ${input.path}`))
    return yield* TestSelectCore.answer({
      root,
      changes: [{ status: input.status ?? 'M', path: input.path }],
      records,
      traces: input.traced ? TestSelectCore.foldTraces({ merged: emptyTrace, files: [] }) : Option.none(),
      universe: Effect.succeed(universe),
      text,
      after: side,
      before: file => (file === input.path ? Effect.succeed(Option.some(`before ${file}`)) : side(file)),
    })
  }).pipe(Effect.provide(NodeServices.layer))

const filesOf = (selection: Effect.Success<ReturnType<typeof answerFor>>) => (selection._tag === 'Selected' ? selection.files : ['FULL'])

describe('exact selection', () => {
  it.effect('selects the REPL bundle when Rolldown hides a changed source from the trace', () =>
    Effect.gen(function* () {
      const files = filesOf(yield* answerFor({ path: 'plugins/agent-loop/src/question-answers.ts', traced: true }))
      expect(files).toContain('apps/cli/test/bundle-ascii.test.ts')
    }),
  )

  it.effect('with a trace, a README mark selects the spawning reader, not every test that loads a module spelling README.md', () =>
    Effect.gen(function* () {
      const files = filesOf(yield* answerFor({ path: 'plugins/memory/README.md', traced: true }))
      expect(files).toContain('tooling/readmes/test/readmes.test.ts')
      expect(files).not.toContain('plugins/manager/test/boot.test.ts')
      expect(files).not.toContain('plugins/manager/test/other.test.ts')
    }),
  )

  it.effect('without a trace, the marks stay the only answer and keep every marked loader', () =>
    Effect.gen(function* () {
      const files = filesOf(yield* answerFor({ path: 'plugins/memory/README.md', traced: false }))
      expect(files).toContain('plugins/manager/test/boot.test.ts')
    }),
  )

  it.effect('a plan a spawning module cites only in a comment selects none of its loaders', () =>
    Effect.gen(function* () {
      expect(filesOf(yield* answerFor({ path: 'plans/03-harness.md', traced: true }))).not.toContain('apps/cli/test/attach.test.ts')
    }),
  )

  it.effect('a module that names a file selects the tests that could have read it out of sight, not one whose trace is complete', () =>
    Effect.gen(function* () {
      const files = filesOf(yield* answerFor({ path: 'apps/web/src/web/entry.ts', traced: true }))
      expect(files).toContain('apps/web/test/serves.test.ts')
      expect(files, 'a test that names the file itself always runs').toContain('apps/web/test/names.test.ts')
      expect(files).not.toContain('apps/web/test/loads.test.ts')
    }),
  )

  it.effect('with a trace, an added module selects the loaders of its own folder that glob, not every test that loaded a sibling', () =>
    Effect.gen(function* () {
      const added = (path: string, traced: boolean) => Effect.map(answerFor({ path, status: 'A', traced }), filesOf)
      expect(yield* added('verification/bench/picker-open/open.ts', true)).not.toContain('verification/test/scratch.test.ts')
      const traced = yield* added('plugins/manager/src/template-two.ts', true)
      expect(traced).toContain('plugins/manager/test/glob.test.ts')
      expect(traced).not.toContain('plugins/manager/test/boot.test.ts')
      expect(yield* added('plugins/manager/src/template-two.ts', false), 'no trace says who lists the folder').toContain('plugins/manager/test/boot.test.ts')
    }),
  )

  it.effect('the quarantine tooling runs only for a quarantine edit', () =>
    Effect.gen(function* () {
      expect(filesOf(yield* answerFor({ path: 'plugins/memory/README.md', traced: true }))).not.toContain('tooling/quarantine/test/entries.test.ts')
    }),
  )

  it.effect('a data path no trace names selects the tests that name it, not its whole package', () =>
    Effect.gen(function* () {
      const selection = yield* answerFor({ path: 'plugins/checks/test/old-name-allowlist.json', traced: true })
      const files = filesOf(selection)
      expect(files).toContain('plugins/checks/test/old-name.test.ts')
      expect(files).not.toContain('plugins/checks/test/unrelated.test.ts')
    }),
  )

  it.effect('every selected file says why it was selected', () =>
    Effect.gen(function* () {
      const selection = yield* answerFor({ path: 'plugins/manager/src/template.ts', traced: true })
      expect(selection._tag).toBe('Selected')
      if (selection._tag !== 'Selected') return
      expect(selection.files.length).toBeGreaterThan(0)
      for (const file of selection.files) expect(selection.why?.[file]?.length, file).toBeGreaterThan(0)
      expect(selection.why?.['plugins/manager/test/boot.test.ts']).toContain('imports plugins/manager/src/template.ts')
    }),
  )
})
