import { type KitEntry, kitLayout } from './kit.ts'
import { type TestRunData, testRun } from './test-run.ts'

const failingRun: TestRunData = {
  files: { passed: 2, failed: 1, skipped: 0, total: 3 },
  tests: { passed: 14, failed: 1, skipped: 1, total: 16 },
  duration: '1.4s',
  failures: [
    {
      file: 'src/math.test.ts',
      name: 'sums > adds two numbers',
      message: 'AssertionError: expected 3 to be 4',
      hint: 'Check the addend order.',
      location: 'src/math.test.ts:12:3',
      diff: [
        { kind: 'expected', text: '4' },
        { kind: 'actual', text: '3' },
        { kind: 'context', text: 'add(1, 2)' },
      ],
      excerpt: [
        { line: 11, text: 'const sum = add(1, 2)', failing: false },
        { line: 12, text: 'expect(sum).toBe(4)', failing: true },
      ],
      frames: ['at src/math.test.ts:12:3', 'at src/runner.ts:8:1'],
    },
  ],
  byFile: [
    {
      file: 'src/math.test.ts',
      status: 'failed',
      tests: 4,
      failed: 1,
      skipped: 1,
      durationMs: 420,
      cases: [
        { name: 'adds two numbers', suites: ['sums'], status: 'failed', durationMs: 120 },
        { name: 'subtracts', suites: ['sums'], status: 'passed', durationMs: 80 },
        { name: 'is slow', suites: ['sums'], status: 'passed', durationMs: 300 },
        { name: 'is skipped', suites: ['sums'], status: 'skipped', durationMs: null },
      ],
    },
    {
      file: 'src/format.test.ts',
      status: 'passed',
      tests: 5,
      failed: 0,
      skipped: 0,
      durationMs: 210,
    },
    {
      file: 'src/parse.test.ts',
      status: 'passed',
      tests: 7,
      failed: 0,
      skipped: 0,
      durationMs: 190,
    },
  ],
}

const greenRun: TestRunData = {
  files: { passed: 2, failed: 0, skipped: 0, total: 2 },
  tests: { passed: 12, failed: 0, skipped: 0, total: 12 },
  duration: '840ms',
  failures: [],
  byFile: [
    {
      file: 'src/math.test.ts',
      status: 'passed',
      tests: 6,
      failed: 0,
      skipped: 0,
      durationMs: 410,
      cases: [
        { name: 'adds', suites: ['sums'], status: 'passed', durationMs: 120 },
        { name: 'subtracts', suites: ['sums'], status: 'passed', durationMs: 80 },
      ],
    },
    {
      file: 'src/format.test.ts',
      status: 'passed',
      tests: 6,
      failed: 0,
      skipped: 0,
      durationMs: 430,
    },
  ],
}

const state = <Msg>(act: (label: string) => Msg) => ({
  ui: (_key: string): string | undefined => undefined,
  set: (key: string, value: string): Msg => act(`Set ${key} to ${value}`),
})

export const testRunKit: KitEntry = {
  id: 'test-run',
  title: 'Test run',
  group: 'Display',
  source: "import { testRun, testFailureText } from '@notrecode/web-plugin/test-run'",
  covers: ['@notrecode/web-plugin/test-run'],
  description:
    'One test run drawn flat: headline summary and tally bar, filters over the listed cases, per-file rows with their cases, and each failure under its case with diff, excerpt, location, frames and actions.',
  keywords: ['tests', 'vitest', 'results', 'failures', 'diff', 'checks'],
  props: [
    { name: 'h', type: 'Html.H<Msg>', description: "The view's HTML vocabulary." },
    { name: 'id', type: 'string', description: 'Unique on the page; prefixes element ids and the tabs key.' },
    { name: 'data', type: 'TestRunData', description: 'The run tallies, file rows and failures.' },
    {
      name: 'state',
      type: '{ ui: (key: string) => string | undefined; set: (key: string, value: string) => Msg }',
      description: 'Reads and writes the open, filter, file and frame choices by key.',
    },
    { name: 'headline', type: 'boolean', default: 'true', description: 'False leaves the first line out and always shows the body.' },
    {
      name: 'openLocation',
      type: '(location: string) => { title: string; message: Msg } | null',
      description: 'Opens a failure location, or null to draw it as plain mono text.',
    },
    {
      name: 'actions',
      type: '(failure: TestRunFailure, index: number) => View.Children<Msg>',
      description: 'Extra buttons before Copy for a failure.',
    },
    { name: 'copy', type: '(text: string) => Msg', description: 'Copies the failure text; no Copy button without it.' },
  ],
  usage:
    "testRun(h, { id: 'run', data, state: { ui: key => model.ui[key], set: (key, value) => Message.SetUi({ key, value }) }, openLocation: () => null, copy: text => Message.Copied({ text }) })",
  examples: [
    {
      id: 'failing',
      label: 'A failing run, open with its failing file and failure detail',
      states: ['open'],
      code: "testRun(h, { id: 'kit-test-run-failing', data: failingRun, state, openLocation: () => null, copy: text => act('Copy failure') })",
      render: (h, act) =>
        h.div.class(kitLayout.stack).children(
          testRun(h, {
            id: 'kit-test-run-failing',
            data: failingRun,
            state: state(act),
            openLocation: () => null,
            copy: () => act('Copy failure'),
          }),
        ),
    },
    {
      id: 'green',
      label: 'A green run, closed by default',
      states: ['default'],
      code: "testRun(h, { id: 'kit-test-run-green', data: greenRun, state, openLocation: () => null })",
      render: (h, act) =>
        h.div.class(kitLayout.stack).children(
          testRun(h, {
            id: 'kit-test-run-green',
            data: greenRun,
            state: state(act),
            openLocation: () => null,
          }),
        ),
    },
  ],
}
