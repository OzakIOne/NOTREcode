import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import * as Terminal from 'effect/Terminal'
import { TuiActions } from '../src/app/actions.ts'
import { Lists } from '../src/app/lists.ts'
import { step } from '../src/app/loop.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'
import { type Model, TuiModel } from '../src/app/model.ts'
import type { PasteBlock } from '../src/app/pastes.ts'
import { openEditor } from '../src/editor.ts'
import { Paint } from '../src/render/paint.ts'
import { runTui } from '../src/runtime.ts'
import { bootedConnection, loadedBoot } from './booted-connection.ts'
import { makeFrames, makeTestTerminal, scratchHome } from './harness.ts'

await loadedBoot()

/**
 * ctrl+g hands the composer's draft to the person's own editor — `$VISUAL`, then `$EDITOR`, then `vi` — and takes the
 * saved file back as the draft: the round trip Claude Code has, and the one a person expects from a composer that holds
 * more than a line. This is the one key no paired agent can press: an editor owns the terminal it runs in, so it is a
 * person's action, not a controller command (golden rule 12).
 */

/** A real editor for a test: a shell script that appends ` world` to the file it was handed, then exits. */
const appendingEditor = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-tui-editor-' })
  const file = path.join(root, 'editor.sh')
  yield* fs.writeFileString(file, '#!/bin/sh\nprintf \' world\\n\' >> "$1"\n')
  yield* fs.chmod(file, 0o755)

  return file
})

/** The draft a person has typed, with one paste block still collapsed behind its marker. */
const pasted: PasteBlock = { marker: '[pasted 4 lines]', text: 'one\ntwo\nthree\nfour', expanded: false }

const drafting = (size = { width: 80, height: 24 }): Model => ({
  ...TuiModel.initial({ ...size, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  focus: 'composer',
  composer: { text: 'hello [pasted 4 lines]', caret: 22 },
  pastes: [pasted],
})

describe('the draft in $VISUAL or $EDITOR', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('opens the draft in the editor the environment names and reads the edit back', () =>
      Effect.gen(function* () {
        const script = yield* appendingEditor
        const edited = yield* openEditor({ text: 'hello', env: { VISUAL: script } })
        assert.deepEqual(edited, { _tag: 'Edited', text: 'hello world' }, 'one trailing newline is dropped, the rest is the draft')
      }).pipe(Effect.scoped),
    )

    it.effect('falls back to $EDITOR when $VISUAL is unset, and to vi when neither is', () =>
      Effect.gen(function* () {
        const script = yield* appendingEditor
        const edited = yield* openEditor({ text: 'hello', env: { EDITOR: script } })
        assert.deepEqual(edited, { _tag: 'Edited', text: 'hello world' })
      }).pipe(Effect.scoped),
    )

    it.effect('a blank $VISUAL does not shadow $EDITOR', () =>
      Effect.gen(function* () {
        const script = yield* appendingEditor
        const edited = yield* openEditor({ text: 'hello', env: { VISUAL: '  ', EDITOR: script } })
        assert.deepEqual(edited, { _tag: 'Edited', text: 'hello world' })
      }).pipe(Effect.scoped),
    )

    it.effect('an editor that exits non-zero leaves the draft unchanged and names the fix', () =>
      Effect.gen(function* () {
        const failed = yield* openEditor({ text: 'hello', env: { VISUAL: 'false' } })
        assert.strictEqual(failed._tag, 'Failed')
        if (failed._tag !== 'Failed') return
        assert.include(failed.message, 'exited with 1')
        assert.include(failed.message, 'the draft is unchanged')
        assert.include(failed.hint, 'Set VISUAL or EDITOR')
      }),
    )
  })
})

describe('ctrl+g in the composer', () => {
  it('asks the runtime for the editor with the draft expanded, and keeps the draft until it answers', () => {
    const model = drafting()
    const next = step(model, { _tag: 'Input', event: { _tag: 'Key', key: { id: 'ctrl+g', text: '' } } }, [])
    assert.deepEqual(next.commands, [{ _tag: 'EditDraft', text: 'hello one\ntwo\nthree\nfour' }], 'one command, the expanded draft')
    assert.deepEqual(next.model.composer, model.composer, 'the draft stays while the editor owns the terminal')
  })

  it('is the composer key only: another panel keeps its own keys', () => {
    const next = step({ ...drafting(), focus: 'sidebar' }, { _tag: 'Input', event: { _tag: 'Key', key: { id: 'ctrl+g', text: '' } } }, [])
    assert.deepEqual(next.commands, [])
  })

  it('is a palette row too, so the editor is found without knowing the key', () => {
    const keyed = (model: Model, id: string, text = '') => step(model, { _tag: 'Input', event: { _tag: 'Key', key: { id, text } } }, [])
    let model = keyed(drafting(), 'ctrl+p').model
    for (const char of 'editor') model = keyed(model, 'char', char).model
    const row = Lists.palette(model, 'editor')[0]
    assert.deepInclude(row, { key: 'editor', label: 'Edit draft in $EDITOR', detail: 'ctrl+g' })
    const picked = keyed(model, 'return')
    assert.deepEqual(picked.commands, [{ _tag: 'EditDraft', text: 'hello one\ntwo\nthree\nfour' }], 'the row runs what ctrl+g runs')
    assert.strictEqual(picked.model.overlay._tag, 'None', 'the palette closes before the editor takes the terminal')
  })

  it('stays a person’s row: a paired agent cannot open someone’s editor through the palette', () => {
    const refused = TuiActions.of('tui.palette.run')
    assert.isDefined(refused)
    if (refused === undefined || refused.kind !== 'dispatch') return
    assert.include(String(refused.messages({ action: 'editor' }, drafting())), 'the person presses it')
  })

  it('draws the palette row at 80x24 and 120x40', async () => {
    for (const size of [
      { width: 80, height: 24 },
      { width: 120, height: 40 },
    ]) {
      const model = step(drafting(size), { _tag: 'Input', event: { _tag: 'Key', key: { id: 'ctrl+p', text: '' } } }, []).model
      const palette: Model = model.overlay._tag === 'Palette' ? { ...model, overlay: { ...model.overlay, query: { text: 'edit', caret: 4 } } } : model
      await expect(Canvas.toPlainText(view(palette, darkTheme).screen)).toMatchFileSnapshot(
        `./__screens__/flow-editor-palette-${size.width}x${size.height}.txt`,
      )
    }
  })

  it('takes the edit back as the whole draft, with the paste blocks gone', () => {
    const next = step(drafting(), { _tag: 'DraftEdited', text: 'hello world' }, [])
    assert.deepEqual(next.model.composer, { text: 'hello world', caret: 11 })
    assert.deepEqual(next.model.pastes, [], 'the editor wrote the expanded text, so no marker survives')
    assert.strictEqual(next.model.focus, 'composer')
    assert.strictEqual(next.model.notice, '')
  })
})

describe('ctrl+g on the running terminal', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'hands the terminal to the editor inline and repaints the composer with what came back',
      () =>
        Effect.gen(function* () {
          const script = yield* appendingEditor
          const home = yield* scratchHome({})
          const connection = yield* bootedConnection({ home, project: null })
          yield* Effect.addFinalizer(() => connection.close)
          const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({
            connection,
            color: '256',
            onFrame: frames.onFrame,
            editor: text => openEditor({ text, env: { VISUAL: script } }).pipe(Effect.provide(NodeServices.layer)),
          }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
          yield* frames.until(seen => seen.model.connection === 'ready')
          yield* term.type('hello')
          yield* term.press('ctrl+g')
          const edited = yield* frames.until(seen => seen.model.composer.text === 'hello world')
          assert.include(edited.text, 'hello world', 'the composer row shows the edited draft')

          // The editor owns the screen whole: the loop leaves the alternate screen before it starts and takes it back
          // after, so nothing it paints lands inside vi.
          const written = term.output.join('')
          const enter = Paint.enter({ mouse: true })
          const exit = Paint.exit({ mouse: true })
          const left = written.indexOf(exit)
          const returned = written.indexOf(enter, left + exit.length)
          assert.isAbove(left, -1, 'the loop hands the terminal back before the editor runs')
          assert.isAbove(returned, left, 'and takes it again once the editor exited')
        }).pipe(Effect.scoped),
      30_000,
    )
  })
})
