// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { WebKeys } from '../src/web/ui-control/key-bindings.ts'
import { FocusInput, LoadTools, PaletteMessage, PaletteNoDeps, type PaletteProps, ReadScopes } from '../src/web/views/palette-component.ts'
import { loadShellActions, type PaletteContext } from '../src/web/views/palette.ts'
import { loadPaletteTools } from '../src/web/views/palette-tools.ts'
import { appeared } from '@notrecode/web-testing/appeared'
import { bootShell } from './fixtures/shell-root.ts'

/**
 * Keys where the action lives (plans/work/web-keyboard-and-navigation.md, S4): Linear's tooltips print their key,
 * Raycast's and VS Code's palettes a key column. A palette row and a launcher show the key `WebCommands.keys` binds to
 * their command, and a chord is announced through `aria-keyshortcuts`.
 */

const context: PaletteContext = {
  threadId: 't1',
  followedThreadId: 't1',
  runId: '',
  busy: false,
  runFailed: false,
  pendingApproval: null,
  composerOpen: true,
  canSend: false,
  canAttach: true,
  enabledPlugins: [],
  pluginsLoaded: false,
}

const props: PaletteProps = { query: '', tool: '', error: '', context, object: null, objectOnly: false, sheet: false, needsReload: false, capture: null }

describe('keys where the action lives', () => {
  it('formats a binding once, for the sheet, the tips and aria-keyshortcuts', () => {
    assert.strictEqual(WebKeys.bindingLabel('G N', false), 'G then N')
    assert.strictEqual(WebKeys.bindingLabel('Mod+K', true), '⌘+K')
    assert.strictEqual(WebKeys.bindingLabel('Alt+ArrowDown', false), 'Alt+↓')
    assert.strictEqual(WebKeys.ariaKeys('Mod+K', false), 'Control+K')
    assert.strictEqual(WebKeys.ariaKeys('Mod+K', true), 'Meta+K')
    assert.isUndefined(WebKeys.ariaKeys('G N', true), 'a sequence has no aria-keyshortcuts form')
    assert.deepStrictEqual(WebKeys.keysOf('page.thread.new'), ['G N'])
    // The palette's own closing ⌘K is a `when` binding: only the opening one is the command's key.
    assert.deepStrictEqual(WebKeys.keysOf('page.overlays.dismiss'), [])
  })

  it.effect('scene: a palette row prints the key of the command it runs, and announces a chord', () =>
    Effect.gen(function* () {
      yield* loadShellActions
      yield* loadPaletteTools
      const s = yield* HtmlScene.make(PaletteNoDeps, props)
      s.resolve(LoadTools, PaletteMessage.ToolsLoaded({ tools: [] }))
      s.resolve(ReadScopes, PaletteMessage.ScopesFound({ query: '', read: { scopes: [], rows: {}, error: '', failures: {} } }))
      s.resolve(FocusInput, PaletteMessage.Focused())
      s.expect(Locator.attr('data-row-keys', 'G N'))
        .toHaveText('GthenN')
        .expect(Locator.attr('data-row-keys', '?'))
        .toHaveText('?')
        .expect(Locator.attr('aria-keyshortcuts', '?'))
        .toExist()
    }),
  )

  it.effect('the sidebar head and the rail foot name their keys in their tips', () =>
    Effect.gen(function* () {
      const page = yield* bootShell()
      const palette = yield* appeared(page.element, '#sidebar-palette')
      assert.match(palette.getAttribute('aria-keyshortcuts') ?? '', /^(Meta|Control)\+K$/u)
      assert.match(palette.getAttribute('data-tip') ?? '', /^Command palette \((⌘|Ctrl)\+K\)$/u)
      const newThread = yield* appeared(page.element, '#sidebar-new-thread')
      assert.strictEqual(newThread.getAttribute('data-tip'), 'New thread (G then N)')
      const settings = yield* appeared(page.element, '#open-settings')
      assert.match(settings.getAttribute('data-tip') ?? settings.getAttribute('title') ?? '', /G then S/u)
    }).pipe(Effect.scoped),
  )
})
