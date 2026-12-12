// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { UiSource } from '@maocode/webmcp/ui-source'
import type { InlineConfig, Plugin } from 'vite'
import { webViteConfig } from '../src/vite-config.ts'
import { UiSourceStamp } from '../src/vite-ui-source.ts'

const root = new URL('..', import.meta.url).pathname

const fixture = [
  "import { Html } from '@effect/ui/html'",
  "export const Fixture = Html.component({ name: 'Fixture', model: M, message: E }).make({",
  '  view: (_state, h) =>',
  '    h.div.children(',
  '      // h.span in a comment stays as it is',
  "      h.button.attr('data-part', 'send').children('Send'),",
  '      h.divider,',
  '    ),',
  '})',
].join('\n')

const pluginNamed = (config: InlineConfig, name: string): Plugin | undefined => {
  const found = (config.plugins ?? []).flat().find(plugin => typeof plugin === 'object' && plugin !== null && 'name' in plugin && plugin.name === name)
  // SAFETY: a Vite plugin object is the only entry with a `name` in the config's plugin list.
  return found as Plugin | undefined
}

describe('dev UI source map (V3)', () => {
  it('stamps each element builder with its file:line and the component defined around it', () => {
    const stamped = UiSourceStamp.stamp({ code: fixture, file: 'apps/web/src/web/views/fixture.ts' })
    assert.isDefined(stamped)
    const lines = (stamped ?? '').split('\n')
    assert.include(lines[3], "h.div.attr('data-mao-source', 'apps/web/src/web/views/fixture.ts:4').attr('data-mao-component', 'Fixture').children(")
    assert.include(lines[5], "h.button.attr('data-mao-source', 'apps/web/src/web/views/fixture.ts:6')")
    assert.strictEqual(lines[4], fixture.split('\n')[4], 'a comment is not code')
    assert.strictEqual(lines[6], fixture.split('\n')[6], '`h.divider` is no element tag')
    assert.strictEqual(lines.length, fixture.split('\n').length, 'lines never move, so the dev source map still holds')
    assert.isUndefined(UiSourceStamp.stamp({ code: 'export const a = 1', file: 'apps/web/src/a.ts' }), 'a file without builders is left alone')
  })

  // r43: the UI kit panel would not load in dev: a kit entry's `usage` string names `h.div`, and the stamp wrote quotes
  // into that string, a parse error in every `*.kit.ts`.
  it('leaves a builder written inside a string or a template alone: it is text, not code', () => {
    const code = [
      "const usage = 'h.div.class(x).children(h.span)'",
      'const other = "h.button.on(click)"',
      'const shown = `h.p ${h.span.class(y)} h.li`',
      'const real = h.div.class(z)',
    ].join('\n')
    const stamped = (UiSourceStamp.stamp({ code, file: 'packages/x.kit.ts' }) ?? '').split('\n')
    assert.strictEqual(stamped[0], "const usage = 'h.div.class(x).children(h.span)'")
    assert.strictEqual(stamped[1], 'const other = "h.button.on(click)"')
    assert.match(stamped[2] ?? '', /^const shown = `h\.p \$\{h\.span\.attr\('data-mao-source', 'packages\/x\.kit\.ts:3'\)\.class\(y\)\} h\.li`$/u)
    assert.match(stamped[3] ?? '', /^const real = h\.div\.attr\('data-mao-source', 'packages\/x\.kit\.ts:4'\)\.class\(z\)$/u)
  })

  it('names a view file’s builders after the component whose file imports it, as the dev server meets them', () => {
    const repo = '/repo/'
    const transform = UiSourceStamp.transformer({ root: repo })
    const run = (code: string, id: string) => transform(code, id)?.code
    run(
      "import { composerView } from './composer-view.ts'\nexport const Composer = Html.component({ name: 'Composer' }).make({ view: composerView })",
      `${repo}apps/web/src/web/views/composer-component.ts`,
    )
    const view = run(
      "import { sendButton } from './send.ts'\nexport const composerView = (h) => h.form.children(sendButton(h))",
      `${repo}apps/web/src/web/views/composer-view.ts`,
    )
    assert.include(view, "h.form.attr('data-mao-source', 'apps/web/src/web/views/composer-view.ts:2').attr('data-mao-component', 'Composer')")
    const nested = run('export const sendButton = (h) => h.button', `${repo}apps/web/src/web/views/send.ts`)
    assert.include(nested, "attr('data-mao-component', 'Composer')", 'a view the view imports belongs to the same component')
    const lone = run('export const other = (h) => h.div', `${repo}apps/web/src/web/views/other.ts`)
    assert.notInclude(lone, 'data-mao-component', 'a file no component imports names none')
  })

  it('runs in the dev server only, so a production build carries no source path', () => {
    const plugin = pluginNamed(webViteConfig({ root }), 'maocode:ui-sources')
    assert.isDefined(plugin)
    assert.strictEqual(plugin?.apply, 'serve')
    assert.isUndefined(pluginNamed(webViteConfig({ root, env: { NOTRECODE_UI_SOURCES: '0' } }), 'maocode:ui-sources'), 'NOTRECODE_UI_SOURCES=0 turns it off')
  })

  it('resolves a DOM element to its file:line, its component chain and its part', () => {
    document.body.innerHTML = [
      '<div data-mao-source="apps/web/src/web/shell/root.ts:40" data-mao-component="Shell">',
      '  <form data-mao-source="apps/web/src/web/views/composer-view.ts:12" data-mao-component="Composer" data-part="composer">',
      '    <button data-mao-source="apps/web/src/web/views/composer-view.ts:30" data-mao-component="Composer"><span id="label">Send</span></button>',
      '  </form>',
      '</div>',
    ].join('')
    const label = document.getElementById('label')
    assert.isNotNull(label)
    if (label === null) return
    assert.deepStrictEqual(UiSource.of(label), {
      source: { file: 'apps/web/src/web/views/composer-view.ts', line: 30 },
      components: ['Composer', 'Shell'],
      part: 'composer',
    })
    document.body.innerHTML = '<p id="bare">no stamps: a production page</p>'
    const bare = document.getElementById('bare')
    if (bare === null) return
    assert.deepStrictEqual(UiSource.of(bare), { components: [] })
  })
})
