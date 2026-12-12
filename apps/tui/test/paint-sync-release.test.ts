import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { Paint } from '../src/render/paint.ts'
import { Canvas, type Screen } from '../src/render/screen.ts'
import { replay } from './harness.ts'

/**
 * A frame opens a DEC synchronized update (`?2026h`) and closes it (`?2026l`) in the same write, so a frame that
 * reached the terminal whole leaves nothing open. A write can still stop between the two — the frame runs into the
 * terminal's write budget, the process is torn down mid-frame — and teardown must not assume the frame's own reset
 * arrived: a synchronized update left open holds every byte after it, the alternate-screen restore included.
 */

const size = { columns: 12, rows: 3 }

const screen = (lines: ReadonlyArray<string>): Screen => {
  const next = Canvas.create(size.columns, size.rows)
  lines.forEach((line, y) => Canvas.put(next, 0, y, line))
  return next
}

const frame = screen(['hello', '日本 wide', 'end'])
const opened = Paint.frame({ previous: undefined, next: frame, depth: 'none', cursor: null })
const reset = '\u001b[?2026l'

/** The same frame, with its trailing reset withheld: mode 2026 is open and the bytes after this point hang. */
const truncated = opened.slice(0, opened.lastIndexOf(reset))

/** The modes teardown restores, in the order it must restore them after ending the synchronized update. */
const restores = ['\u001b[<u', '\u001b[>4;0m', '\u001b[?1006l', '\u001b[?1002l', '\u001b[?1000l', '\u001b[?2004l', '\u001b[0m', '\u001b[?25h', '\u001b[?1049l']

describe('paint teardown', () => {
  it('a frame that opened a synchronized update and never closed it is released by teardown', () => {
    const output = truncated + Paint.exit({ mouse: true })
    assert.strictEqual(truncated.includes(reset), false, 'the prefix is a frame whose reset never arrived')
    assert.strictEqual(output.split(reset).length - 1, 1, 'exactly one reset releases the update teardown found open')
  })

  it('teardown ends the synchronized update before it restores any other mode', () => {
    const exit = Paint.exit({ mouse: true })
    assert.strictEqual(exit.startsWith(reset), true, 'the reset is the first byte teardown writes')
    const order = exit.indexOf(reset)
    for (const token of restores) {
      assert.ok(exit.indexOf(token) > order, `teardown restores ${JSON.stringify(token)} only after releasing the update`)
    }
    assert.strictEqual(exit.includes('\u001b[?2026h'), false, 'teardown never opens an update')
  })

  it('the restores keep their order, with and without mouse reporting', () => {
    for (const mouse of [true, false]) {
      const exit = Paint.exit({ mouse })
      assert.strictEqual(exit.indexOf(reset), 0)
      const restoresWithMouse = mouse ? restores : restores.filter(token => !token.includes('100'))
      const seen = restoresWithMouse.map(token => exit.indexOf(token))
      for (const [index, position] of seen.entries()) {
        assert.notStrictEqual(position, -1, `mouse ${mouse}: teardown restores ${JSON.stringify(restoresWithMouse[index])}`)
        if (index > 0)
          assert.ok(position > (seen[index - 1] ?? -1), `mouse ${mouse}: ${JSON.stringify(restoresWithMouse[index])} comes after the one before it`)
      }
      if (!mouse) assert.strictEqual(exit.includes('\u001b[?100'), false, 'nothing to restore when mouse reporting was never asked for')
    }
  })

  it('a teardown after a whole frame repeats the reset, so rendering is unchanged', () => {
    const exit = Paint.exit({ mouse: false })
    const output = opened + exit
    assert.strictEqual(opened.split(reset).length - 1, 1, 'a frame still closes its own synchronized update')
    assert.strictEqual(output.split(reset).length - 1, 2, 'the second reset is the idle one teardown always writes')
    assert.strictEqual(replay(opened, size), Canvas.toPlainText(frame), 'the frame bytes render the same screen as before')
  })
})

/** The captured teardown bytes: the reset first, then the modes in their existing order, at both mouse settings. */
const samples = (): string => {
  const parts: Array<string> = [
    'terminal release: Paint.exit ends DEC synchronized output (mode 2026) before restoring every other mode',
    'apps/tui/src/render/paint.ts exitSequence; a frame writes 2026 around itself, so teardown cannot assume its reset arrived',
    `frame prefix, reset withheld: ${JSON.stringify(truncated)}`,
    `exit, mouse reporting: ${JSON.stringify(Paint.exit({ mouse: true }))}`,
    `exit, no mouse: ${JSON.stringify(Paint.exit({ mouse: false }))}`,
    `prefix + exit, mouse reporting: ${JSON.stringify(truncated + Paint.exit({ mouse: true }))}`,
    'a terminal left inside an open synchronized update holds the alternate-screen restore; SIGKILL still leaves it open',
  ]
  return parts.join('\n')
}

describe('paint sync release samples', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('the captured samples are what teardown writes', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const file = path.join(import.meta.dirname, '..', 'artifacts', 'g2-terminal-release.txt')
        const text = `${samples()}\n`
        if (process.env['NOTRECODE_SCREENSHOTS'] === '1') yield* fs.writeFileString(file, text)
        assert.strictEqual(yield* fs.readFileString(file), text, 'apps/tui/artifacts/g2-terminal-release.txt drifted; refresh it with NOTRECODE_SCREENSHOTS=1')
      }),
    )
  })
})
