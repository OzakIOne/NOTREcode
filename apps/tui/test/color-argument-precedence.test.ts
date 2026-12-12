import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { Thread } from '@maocode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import * as Terminal from 'effect/Terminal'
import { FirstFrame } from '../src/app/first-frame.ts'
import { mouseEnabled, parseArguments } from '../src/arguments.ts'
import { makeTestTerminal, scratchHome } from './harness.ts'

/**
 * `--color auto` asks for the terminal's own answer again, so it clears whatever an earlier `--color` picked: the last
 * flag wins. Treating `auto` as a no-op would leave `mao tui --color none --color auto` colorless on a 256-color
 * terminal, which is the opposite of what the flag says.
 */

const colorOf = (argv: ReadonlyArray<string>, env: Readonly<Record<string, string | undefined>>) => {
  const parsed = parseArguments(argv, env)
  assert.strictEqual(parsed._tag, 'Run', `expected a run, got ${parsed._tag}`)
  return parsed._tag === 'Run' ? parsed.options.color : undefined
}

const xterm256 = { TERM: 'xterm-256color' }

describe('--color precedence', () => {
  it('a later auto resets an earlier depth to what the terminal reports', () => {
    assert.strictEqual(colorOf(['--color', 'none', '--color', 'auto'], xterm256), '256')
    assert.strictEqual(colorOf(['--color', '16', '--color', 'auto'], { TERM: 'xterm-256color', COLORTERM: 'truecolor' }), 'truecolor')
    assert.strictEqual(colorOf(['--color', 'none', '--color', 'auto'], { TERM: 'screen' }), '16')
  })

  it('a later depth overrides an earlier auto, and none overrides the detected answer', () => {
    assert.strictEqual(colorOf(['--color', 'auto', '--color', 'none'], xterm256), 'none')
    assert.strictEqual(colorOf(['--color', 'auto', '--color', '256'], xterm256), '256')
  })

  it('the reset reads NO_COLOR and TERM again, so auto last can end colorless', () => {
    assert.strictEqual(colorOf(['--color', 'truecolor', '--color', 'auto'], { ...xterm256, NO_COLOR: '1' }), 'none')
    assert.strictEqual(colorOf(['--color', '256', '--color', 'auto'], { TERM: 'dumb' }), 'none')
  })

  it('auto alone, or no flag at all, keeps the environment detection', () => {
    assert.strictEqual(colorOf(['--color', 'auto'], xterm256), '256')
    assert.strictEqual(colorOf([], xterm256), '256')
    assert.strictEqual(colorOf([], { TERM: 'xterm-256color', NO_COLOR: '' }), '256')
  })

  it('an invalid value is still the same error, and never resets', () => {
    const parsed = parseArguments(['--color', 'auto', '--color', 'orange'], xterm256)
    assert.deepInclude(parsed, { _tag: 'Invalid', message: '--color takes auto, truecolor, 256, 16 or none, not orange.' })
  })
})

/** What the last session left in the cache: the first frame draws these titles before any runtime exists. */
const drawn: Thread = {
  id: 'thread-from-yesterday',
  title: 'the question I asked yesterday',
  project: null,
  createdBy: { id: 'me', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
}

/** The rows the artifact records: the flag order, the terminal it meets, and what the parser makes of the pair. */
const rows: ReadonlyArray<{ readonly argv: ReadonlyArray<string>; readonly env: Readonly<Record<string, string>> }> = [
  { argv: ['--color', 'none', '--color', 'auto'], env: { TERM: 'xterm-256color' } },
  { argv: ['--color', 'auto', '--color', 'none'], env: { TERM: 'xterm-256color' } },
  { argv: ['--color', '16', '--color', 'auto'], env: { TERM: 'xterm-256color', COLORTERM: 'truecolor' } },
  { argv: ['--color', 'truecolor', '--color', 'auto'], env: { TERM: 'xterm-256color', NO_COLOR: '1' } },
  { argv: ['--color', '256', '--color', 'auto'], env: { TERM: 'dumb' } },
  { argv: ['--color', 'auto'], env: { TERM: 'xterm-256color' } },
]

const label = (row: { readonly argv: ReadonlyArray<string>; readonly env: Readonly<Record<string, string>> }) =>
  `${row.argv.join(' ')}  with ${Object.entries(row.env)
    .map(([name, value]) => `${name}=${value}`)
    .join(' ')}`

/** What a person reads from the frame bytes: cursor moves become line breaks, then every SGR and DEC sequence goes. */
const visible = (bytes: string) =>
  bytes
    // oxlint-disable-next-line eslint/no-control-regex -- the frame's own escape bytes are what this strips
    .replace(/\u001b\[\d+;1H/gu, '\n')
    // oxlint-disable-next-line eslint/no-control-regex -- same bytes, the SGR and DEC sequences left after the cursor moves
    .replace(/\u001b\[[0-9;?>]*[a-zA-Z]/gu, '')
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.trim() !== '')
    .join('\n')

/** The color SGR forms a frame writes, in order of first use: `38;5;255` at 256 colors, `38;2;r;g;b` at truecolor, none at `none`. */
const colorSgr = (bytes: string) => {
  // oxlint-disable-next-line eslint/no-control-regex -- the color escape sequences are the subject
  const found = bytes.matchAll(/\u001b\[[0-9;]*(?:38|48)[;0-9]*m/gu)
  return [...new Set(Array.from(found, match => match[0]))]
}

/**
 * The depth the standalone TUI would paint at for each flag order, and the bytes its first frame writes there: the one
 * scripted home (`FirstFrame.remember`), one 80×24 terminal, the depth the parser resolved from the same `TERM` and
 * `NO_COLOR` the row names. Painted by `FirstFrame.paint`, which is what `mao tui` runs before the runtime exists.
 */
const captures = (home: string): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    yield* FirstFrame.remember({ home, env: {}, target: undefined, threads: [drawn] })
    const width = Math.max(...rows.map(row => label(row).length)) + 2
    const parts: Array<string> = [
      '--color precedence, as the standalone `mao tui` parser resolves it (the last --color wins; auto reads TERM again)',
      `${'flags and terminal'.padEnd(width)}resolved`,
    ]
    for (const row of rows) parts.push(`${label(row).padEnd(width)}${colorOf(row.argv, row.env) ?? '?'}`)
    parts.push('', 'the first frame each depth writes on one scripted home (80x24, mouse from the same flags, local channel):')
    for (const row of rows.slice(0, 2)) {
      const parsed = parseArguments(row.argv, row.env)
      if (parsed._tag !== 'Run') continue
      const term = yield* makeTestTerminal({ columns: 80, rows: 24 })
      const options = {
        home,
        env: row.env,
        color: parsed.options.color,
        mouse: mouseEnabled({ flag: parsed.options.mouse, setting: undefined, env: row.env }),
        target: undefined,
      }
      yield* FirstFrame.paint(options).pipe(Effect.provideService(Terminal.Terminal, term.terminal))
      const bytes = term.output.join('')
      const sgr = colorSgr(bytes)
      parts.push(
        '',
        `-- ${label(row)} --`,
        `resolved ${parsed.options.color}; color SGR ${sgr.length === 0 ? '(none)' : sgr.join(' ')}`,
        `bytes: ${JSON.stringify(bytes)}`,
        'visible:',
        visible(bytes),
      )
    }
    return `${parts.join('\n')}\n`
  })

/** The captured precedence table and frames, next to the fix so a later change to either shows up here. */
describe('the captured --color precedence', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('the artifact is what the parser and the first frame produce', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* scratchHome({})
        const file = path.join(import.meta.dirname, '..', 'artifacts', 'g2-color-precedence.txt')
        const text = yield* captures(home)
        if (process.env['NOTRECODE_SCREENSHOTS'] === '1') yield* fs.writeFileString(file, text)
        assert.strictEqual(yield* fs.readFileString(file), text, 'apps/tui/artifacts/g2-color-precedence.txt drifted; refresh it with NOTRECODE_SCREENSHOTS=1')
      }),
    )
  })
})
