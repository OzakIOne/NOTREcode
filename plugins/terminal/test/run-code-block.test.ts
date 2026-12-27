import { assert, describe, it } from '@effect/vitest'
import { UiContribution } from '@notrecode/runtime-contracts/ui-contribution'
import { Schema } from 'effect'
import { terminalRun } from '../src/contracts.ts'
import { inputPieces, textFor } from '../src/run-in-terminal.ts'
import { runCodeBlock, runInTerminalCommand, terminalPanel } from '../src/ui-metadata.ts'

/**
 * Run in terminal on a shell block of an answer (additions A6, opencode's `CodeBlockAction`): data the page draws as a
 * button before Copy, running the terminal's own page command: the thread's open terminal takes the code, a new one if none is free.
 */
describe('Run in terminal', () => {
  it('decodes as UI any client reads', () => {
    for (const entry of [runCodeBlock, runInTerminalCommand]) assert.deepStrictEqual(Schema.decodeUnknownSync(UiContribution)(entry), entry)
  })

  it('acts on shell blocks with the block and its thread, and goes to the open terminal of the thread, else a new one', () => {
    assert.includeMembers([...runCodeBlock.languages], ['sh', 'bash'])
    assert.notInclude([...runCodeBlock.languages], 'console', 'a console transcript holds prompts and output, not a script')
    assert.strictEqual(runCodeBlock.command, runInTerminalCommand.id)
    // `folder: ''` is the thread's workspace root: a block runs where the thread works, not wherever its shell sits.
    assert.deepStrictEqual(runCodeBlock.input, { thread: '{threadId}', text: '{text}', folder: '' })
    assert.deepStrictEqual(runInTerminalCommand.run, {
      _tag: 'OpenPanel',
      kind: terminalPanel.id,
      params: { thread: '{input.thread}' },
      // The code goes to the operation alone: a panel's params are saved, so a reload would run it again from there.
      from: {
        operation: terminalRun.id,
        input: { thread: '{input.thread}', text: '{input.text}', folder: '{input.folder}', open: '{open.key}' },
        params: { key: 'key' },
      },
    })
    assert.strictEqual(runInTerminalCommand.authority, 'human')
  })
})

describe('textFor', () => {
  it('runs the code from the resolved folder, and sends the block as it is when there is nothing to resolve', () => {
    assert.strictEqual(textFor(undefined, { text: 'pnpm test' }, false), 'pnpm test', 'no folder: wherever the shell is')
    assert.strictEqual(textFor('/w/thread-1', { text: 'pnpm test', folder: '' }, true), 'pnpm test', 'a new terminal starts at the root already')
    assert.strictEqual(textFor('/w/thread-1', { text: 'pnpm test', folder: '' }, false), "cd '/w/thread-1'\npnpm test")
  })

  it('stands the cd on its own line, so every line of the block runs in that folder', () => {
    assert.strictEqual(textFor('/w', { text: 'cd packages/web\npnpm test' }, false), "cd '/w'\ncd packages/web\npnpm test")
    // A background job takes the whole `&&` list with it, folder included: the lines after it ran elsewhere.
    assert.strictEqual(textFor('/w', { text: 'pnpm dev &\ncurl localhost:3000' }, false), "cd '/w'\npnpm dev &\ncurl localhost:3000")
    // Nor does the `cd`'s failure become the `||` branch's business.
    assert.strictEqual(textFor('/w', { text: 'a || b' }, false), "cd '/w'\na || b")
    // No line ends in an `&&` for the shell to wait on (`cd /w && # stop it first` is a syntax error in `bash -n`).
    assert.strictEqual(textFor('/w', { text: '# stop it first\nkill %1' }, false), "cd '/w'\n# stop it first\nkill %1")
    assert.strictEqual(textFor('/w', { text: '\n# a note\necho hi' }, false), "cd '/w'\n\n# a note\necho hi")
  })

  it('types a block that holds only comments and blanks under a bare cd, which changes nothing else', () => {
    assert.strictEqual(textFor('/w', { text: '# nothing to run' }, false), "cd '/w'\n# nothing to run")
    assert.strictEqual(textFor('/w', { text: '  \n\t\n' }, false), "cd '/w'\n  \n\t\n")
  })

  it('quotes a folder holding a quote as one shell word', () => {
    assert.strictEqual(textFor("/w/it's an app", { text: 'ls' }, false), `cd '/w/it'\\''s an app'\nls`)
  })
})

describe('inputPieces', () => {
  it('cut long typed code at 65,536 characters in order and never between a surrogate pair', () => {
    const data = `${'a'.repeat(65_535)}😀${'b'.repeat(100)}`
    const pieces = inputPieces(data)
    assert.deepStrictEqual(
      pieces.map(piece => piece.length),
      [65_535, 102],
    )
    assert.isTrue(pieces[1]?.startsWith('😀'))
    assert.isTrue(pieces.join('') === data)

    const long = 'x'.repeat(70_000)
    const parts = inputPieces(long)
    assert.deepStrictEqual(
      parts.map(piece => piece.length),
      [65_536, 4_464],
    )
    assert.isTrue(parts.join('') === long)
    for (const piece of [...pieces, ...parts]) assert.isTrue(piece.length <= 65_536)
  })
})
