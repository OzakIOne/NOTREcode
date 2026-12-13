import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { expect } from 'vitest'
import type { Selection } from '../src/contracts.ts'
import { TestSelectCore } from '../src/test-select.ts'

/**
 * A source edit that only moves comments or whitespace cannot change what a test observes, so it selects nothing and
 * never trips the whole-project rule (2026-12-13: a docs fold that rewrote one comment in 111 modules selected 1 356 unit
 * files and twice ran past the queue's 1 500 s gate). In-process: the record, the two sides and the change are given, so
 * each case is one call of the shipped `answer`.
 */

const root = '/checkout'

const inertOf = (selection: Selection) => (selection._tag === 'Selected' ? selection.inert : undefined)

const record = JSON.stringify({
  projects: {
    unit: {
      modules: ['src/a.ts', 'src/a.test.ts', 'vitest.config.ts'],
      files: { 'src/a.test.ts': { deps: [1, 0] } },
      config: { deps: [2] },
    },
  },
})

const answerFor = (input: { readonly path: string; readonly before: string; readonly after: string }) =>
  Effect.gen(function* () {
    const records = yield* TestSelectCore.foldRecords({ cwd: root, texts: [record] })
    return yield* TestSelectCore.answer({
      root,
      changes: [{ status: 'M', path: input.path }],
      records,
      traces: Option.none(),
      universe: Effect.succeed(['src/a.test.ts']),
      text: () => Effect.succeed(''),
      after: () => Effect.succeed(Option.some(input.after)),
      before: () => Effect.succeed(Option.some(input.before)),
    })
  }).pipe(Effect.provide(NodeServices.layer))

const source = `/** Says hello (docs/research/old-note.md). */\nexport const a = (): string => 'hello // not a comment'\n`

describe('comment-only edits', () => {
  it.effect('a rewritten comment selects nothing and says why', () =>
    Effect.gen(function* () {
      const answer = yield* answerFor({ path: 'src/a.ts', before: source, after: source.replace('docs/research/old-note.md', 'research/old-note.md') })
      if (answer._tag !== 'Selected') return expect.fail(`a comment edit forced ${answer.reason}`)
      expect(answer.files).toStrictEqual([])
      expect(inertOf(answer)).toStrictEqual([{ path: 'src/a.ts', why: 'comment-only' }])
    }),
  )

  it.effect('reindented code and an added line comment are inert', () =>
    Effect.gen(function* () {
      const after = `// greeting\nexport const a = (): string =>\n  'hello // not a comment'\n`
      const answer = yield* answerFor({ path: 'src/a.ts', before: source, after })
      if (answer._tag !== 'Selected') return expect.fail(`a whitespace edit forced ${answer.reason}`)
      expect(answer.files).toStrictEqual([])
    }),
  )

  it.effect('an edit inside a string that looks like a comment still selects its test', () =>
    Effect.gen(function* () {
      const answer = yield* answerFor({ path: 'src/a.ts', before: source, after: source.replace('// not a comment', '// changed') })
      if (answer._tag !== 'Selected') return expect.fail(`a string edit forced ${answer.reason}`)
      expect(answer.files).toStrictEqual(['src/a.test.ts'])
      expect(inertOf(answer)).toBeUndefined()
    }),
  )

  it.effect('a comment a tool reads (a pure annotation, an environment pragma) is not inert', () =>
    Effect.gen(function* () {
      const answer = yield* answerFor({ path: 'src/a.ts', before: source, after: source.replace("=> 'hello", "=> /*#__PURE__*/ 'hello") })
      if (answer._tag !== 'Selected') return expect.fail(`a pragma edit forced ${answer.reason}`)
      expect(answer.files).toStrictEqual(['src/a.test.ts'])
    }),
  )

  it.effect('a comment edit in the unit project config does not force the whole project', () =>
    Effect.gen(function* () {
      const config = `import { defineConfig } from 'vitest/config'\n\nexport default defineConfig({ test: {} })\n`
      const answer = yield* answerFor({ path: 'vitest.config.ts', before: config, after: `// The one unit project.\n${config}` })
      if (answer._tag !== 'Selected') return expect.fail(`a config comment forced ${answer.reason}`)
      expect(inertOf(answer)).toStrictEqual([{ path: 'vitest.config.ts', why: 'comment-only' }])
    }),
  )

  it.effect('a test file whose comments moved is inert too, unless a docblock sets its environment', () =>
    Effect.gen(function* () {
      const test = `import { it } from 'vitest'\n\nit('a', () => {})\n`
      const noted = yield* answerFor({ path: 'src/a.test.ts', before: test, after: `// a note\n${test}` })
      if (noted._tag !== 'Selected') return expect.fail(`a test comment forced ${noted.reason}`)
      expect(noted.files).toStrictEqual([])
      // Spelled in two parts: Vitest reads this very docblock from this file's own text.
      const docblock = `/** ${['@vitest', 'environment'].join('-')} node */`
      const environment = yield* answerFor({ path: 'src/a.test.ts', before: test, after: `${docblock}\n${test}` })
      if (environment._tag !== 'Selected') return expect.fail(`an environment docblock forced ${environment.reason}`)
      expect(environment.files).toStrictEqual(['src/a.test.ts'])
    }),
  )

  it.effect('a side that does not parse is never inert', () =>
    Effect.gen(function* () {
      const answer = yield* answerFor({ path: 'src/a.ts', before: source, after: `${source}export const = \n` })
      if (answer._tag !== 'Selected') return expect.fail(`a broken edit forced ${answer.reason}`)
      expect(answer.files).toStrictEqual(['src/a.test.ts'])
    }),
  )
})

/** Two packages, so a data path no trace names has an owning package whose unit files the fallback would run. */
const lockfile = ["lockfileVersion: '9.0'", '', 'importers:', '', '  .: {}', '', '  apps/web: {}', ''].join('\n')

const webRecord = JSON.stringify({
  projects: {
    unit: {
      modules: ['apps/web/src/home.ts', 'apps/web/test/home.test.ts', 'apps/web/test/other.test.ts'],
      files: { 'apps/web/test/home.test.ts': { deps: [1, 0] }, 'apps/web/test/other.test.ts': { deps: [2] } },
    },
  },
})

const webTrace = JSON.stringify({ version: 1, files: { 'apps/web/test/home.test.ts': { read: ['apps/web/fixtures/seed.json'], listed: [], probed: [] } } })

const dataAnswer = (change: { readonly status: string; readonly path: string }) =>
  Effect.gen(function* () {
    const records = yield* TestSelectCore.foldRecords({ cwd: root, texts: [webRecord] })
    return yield* TestSelectCore.answer({
      root,
      changes: [change],
      records,
      traces: TestSelectCore.foldTraces({ merged: Option.some(webTrace), files: [] }),
      universe: Effect.succeed(['apps/web/test/home.test.ts', 'apps/web/test/other.test.ts']),
      text: () => Effect.succeed(''),
      after: file => Effect.succeed(file === 'pnpm-lock.yaml' ? Option.some(lockfile) : Option.some('after\n')),
      before: () => Effect.succeed(Option.some('before\n')),
    })
  }).pipe(Effect.provide(NodeServices.layer))

describe('docs-only paths', () => {
  it.effect('an evidence file no trace names selects nothing, not its whole package', () =>
    Effect.gen(function* () {
      const answer = yield* dataAnswer({ status: 'M', path: 'apps/web/artifacts/dogfood/fixes/skew-cli.txt' })
      if (answer._tag !== 'Selected') return expect.fail(`an evidence edit forced ${answer.reason}`)
      expect(answer.files).toStrictEqual([])
      expect(inertOf(answer)).toStrictEqual([{ path: 'apps/web/artifacts/dogfood/fixes/skew-cli.txt', why: 'docs-only' }])
    }),
  )

  it.effect('a deleted research capture no trace names selects nothing', () =>
    Effect.gen(function* () {
      const answer = yield* dataAnswer({ status: 'D', path: 'docs/research/round-1/opus.out' })
      if (answer._tag !== 'Selected') return expect.fail(`a research delete forced ${answer.reason}`)
      expect(answer.files).toStrictEqual([])
    }),
  )

  it.effect('a data file outside the docs still falls back to its package', () =>
    Effect.gen(function* () {
      const answer = yield* dataAnswer({ status: 'M', path: 'apps/web/fixtures/other.json' })
      if (answer._tag !== 'Selected') return expect.fail(`a fixture edit forced ${answer.reason}`)
      expect(answer.files).toStrictEqual(['apps/web/test/home.test.ts', 'apps/web/test/other.test.ts'])
    }),
  )

  it.effect('a docs path a test reads still selects that reader', () =>
    Effect.gen(function* () {
      const answer = yield* dataAnswer({ status: 'M', path: 'apps/web/fixtures/seed.json' })
      if (answer._tag !== 'Selected') return expect.fail(`a traced edit forced ${answer.reason}`)
      expect(answer.files).toStrictEqual(['apps/web/test/home.test.ts'])
    }),
  )
})
