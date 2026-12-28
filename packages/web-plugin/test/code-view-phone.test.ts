// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ThemeColors } from '@notrecode/design/theme'
import { semanticColors, themeNames } from '@notrecode/design/tokens'
import { Effect, FileSystem, Path } from 'effect'
import { type CodeDoc, mountCode, overflowsRight } from '../src/code-view-cm.ts'

/**
 * The phone head's reading density (`rowHeight` in `CodeDoc`): the code and diff rows take the row height it passes,
 * the text reads at 13 px, the hunk header is quiet on no tint and the right-edge fade is short. In the diff view lines
 * wrap under their own indent, the tints are stronger on both the line fill and the changed words, and a plain file
 * keeps scrolling sideways.
 */

const noop = { onPlace: () => undefined, onComment: () => undefined }

const mount = (rowHeight?: number, over: Partial<CodeDoc> = {}) => {
  const parent = document.createElement('div')
  document.body.append(parent)
  const handle = mountCode(
    parent,
    {
      path: 'src/a.ts',
      base: 'const a = 1\nconst b = 2\n',
      head: 'const a = 1\nconst b = 3\n',
      layout: 'unified',
      collapse: true,
      highlightMax: 0,
      ...(rowHeight === undefined ? {} : { rowHeight }),
      ...over,
    },
    noop,
  )
  return { parent, handle }
}

const stylesheet = () => [...document.querySelectorAll('style')].map(tag => tag.textContent ?? '').join('\n')

const hex = (value: string) => [1, 3, 5].map(index => Number.parseInt(value.slice(index, index + 2), 16))
const mix = (top: string, percent: number, bottom: string) => {
  const [above, below] = [hex(top), hex(bottom)]
  return `#${above
    .map((channel, index) =>
      Math.round((channel * percent) / 100 + (below[index] ?? 0) * (1 - percent / 100))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`
}

describe('the code view’s phone density', () => {
  it('reads code rows at the height the viewer passes, with 13 px text, the quiet hunk header and the short fade', () => {
    const { parent, handle } = mount(24)
    try {
      const editor = parent.querySelector<HTMLElement>('.cm-editor')
      assert.isNotNull(editor)
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-row-height'), '24px')
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-fade-width'), '12px')
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-hunk-bg'), 'var(--notre-color-bg-code)')
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-hunk-fg'), 'var(--notre-color-fg-muted)')
      assert.include(editor?.style.fontSize ?? '', 'var(--notre-text-sm)')
      assert.isNotNull(parent.querySelector('[data-code-hunk]'), 'the hunk header is drawn')
    } finally {
      handle.destroy()
      parent.remove()
    }
  })

  it('leaves a desktop view without the phone density', () => {
    const { parent, handle } = mount()
    try {
      const editor = parent.querySelector<HTMLElement>('.cm-editor')
      assert.isNotNull(editor)
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-row-height'), '')
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-fade-width'), '')
    } finally {
      handle.destroy()
      parent.remove()
    }
  })

  it('flags the fade only when the content really overflows to the right', () => {
    const scroll = (clientWidth: number, scrollWidth: number, scrollLeft: number) => ({ clientWidth, scrollWidth, scrollLeft })
    assert.isFalse(overflowsRight(scroll(300, 300, 0)), 'a row that fits has no fade')
    assert.isFalse(overflowsRight(scroll(300, 301, 0)), 'a subpixel rounding is not an overflow')
    assert.isFalse(overflowsRight(scroll(0, 0, 0)), 'an unlaid editor has no fade')
    assert.isTrue(overflowsRight(scroll(300, 320, 0)), 'a row past the edge fades')
    assert.isFalse(overflowsRight(scroll(300, 320, 20)), 'scrolled to its end, the row has no fade')
  })

  it('wraps a diff’s lines under their own indent with the phone density, and keeps a plain file scrolling sideways', async () => {
    const base = '  const net = sum(lines.map(withTax))\n\tconst tabbed = 1\n  \tconst mixed = 1\nconst top = 0\n'
    const head = '  const net = sum(lines.map(price))\n\tconst tabbed = 2\n  \tconst mixed = 2\nconst top = 0\n'
    const diff = mount(24, { base, head })
    try {
      const editor = diff.parent.querySelector<HTMLElement>('.cm-editor')
      const content = diff.parent.querySelector<HTMLElement>('.cm-content')
      assert.isNotNull(editor)
      assert.isNotNull(content)
      assert.isTrue(editor?.classList.contains('cm-phoneDensity'), 'the phone density marks the editor')
      assert.isTrue(editor?.classList.contains('cm-phoneDiff'), 'the phone diff marks the editor')
      assert.isTrue(content?.classList.contains('cm-lineWrapping'), 'the diff wraps its long lines')
      const lines = [...diff.parent.querySelectorAll<HTMLElement>('.cm-line')]
      const indented = lines.find(line => line.textContent?.includes('const net'))
      assert.isDefined(indented, 'the changed head line is drawn')
      assert.strictEqual(indented?.style.getPropertyValue('--code-view-indent'), '2ch')
      const tabbed = lines.find(line => line.textContent?.includes('tabbed'))
      assert.isDefined(tabbed)
      assert.strictEqual(tabbed?.style.getPropertyValue('--code-view-indent'), '', 'a tab indent starts at the text’s left edge')
      const mixed = lines.find(line => line.textContent?.includes('mixed'))
      assert.isDefined(mixed)
      assert.strictEqual(mixed?.style.getPropertyValue('--code-view-indent'), '', 'spaces then a tab also starts at the text’s left edge')
      await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
      const deleted = diff.parent.querySelector<HTMLElement>('.cm-deletedChunk .cm-deletedLine')
      assert.isNotNull(deleted, 'the replaced line is drawn as a deleted line')
      assert.strictEqual(deleted?.style.getPropertyValue('--code-view-indent'), '2ch')
      assert.isNotNull(diff.parent.querySelector('.cm-changeGutter .cm-changedLineGutter'), 'the changed line has its side bar')
      assert.isNotNull(diff.parent.querySelector('.cm-changeGutter .cm-deletedLineGutter'), 'the deleted chunk has its side bar')
      const sheet = stylesheet()
      assert.match(
        sheet,
        /\.cm-phoneDensity \.cm-changedLine[^}]*background-color:\s*color-mix\(in srgb,\s*var\(--notre-color-success\) 20%,\s*transparent\)/u,
        'the changed line keeps its stronger fill across every wrapped row',
      )
      assert.match(
        sheet,
        /\.cm-phoneDensity \.cm-deletedChunk \.cm-deletedLine[^}]*background-color:\s*color-mix\(in srgb,\s*var\(--notre-color-danger\) 20%,\s*transparent\)/u,
        'the deleted line keeps its stronger fill across every wrapped row',
      )
      assert.match(
        sheet,
        /\.cm-phoneDensity\.cm-side-head \.cm-changedText[^}]*background:\s*color-mix\(in srgb,\s*var\(--notre-color-success\) 40%,\s*transparent\)/u,
        'the changed words are stronger than their line',
      )
      assert.match(
        sheet,
        /\.cm-phoneDensity \.cm-deletedChunk \.cm-deletedText[^}]*background:\s*color-mix\(in srgb,\s*var\(--notre-color-danger\) 40%,\s*transparent\)/u,
        'the deleted words are stronger than their line',
      )
      assert.match(
        sheet,
        /\.cm-phoneDiff \.cm-changedLine::before[^{]*\{[^}]*text-indent:\s*0/u,
        'the line’s hanging indent does not push its + or − out of view',
      )
    } finally {
      diff.handle.destroy()
      diff.parent.remove()
    }

    const added = mount(24, { base: null, head: '  const a = 1\n' })
    try {
      const editor = added.parent.querySelector<HTMLElement>('.cm-editor')
      assert.isTrue(editor?.classList.contains('cm-phoneDiff'), 'an added file in a diff wraps too')
      assert.isTrue(added.parent.querySelector('.cm-content')?.classList.contains('cm-lineWrapping'))
    } finally {
      added.handle.destroy()
      added.parent.remove()
    }

    const plain = mount(24, { base: null, head: 'const a = 1\n', plain: true })
    try {
      const editor = plain.parent.querySelector<HTMLElement>('.cm-editor')
      const content = plain.parent.querySelector<HTMLElement>('.cm-content')
      assert.isFalse(content?.classList.contains('cm-lineWrapping'), 'a plain file does not wrap')
      assert.isFalse(editor?.classList.contains('cm-phoneDiff'), 'a plain file has no diff wrap')
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-row-height'), '24px', 'it keeps the phone rows')
    } finally {
      plain.handle.destroy()
      plain.parent.remove()
    }
  })

  it('leaves a desktop diff scrolling sideways without the phone density’s wrap', () => {
    const base = '  const net = sum(lines.map(withTax))\n'
    const head = '  const net = sum(lines.map(price))\n'
    const { parent, handle } = mount(undefined, { base, head })
    try {
      const editor = parent.querySelector<HTMLElement>('.cm-editor')
      const content = parent.querySelector<HTMLElement>('.cm-content')
      assert.isFalse(editor?.classList.contains('cm-phoneDensity'))
      assert.isFalse(editor?.classList.contains('cm-phoneDiff'))
      assert.isFalse(content?.classList.contains('cm-lineWrapping'))
    } finally {
      handle.destroy()
      parent.remove()
    }
  })

  it('keeps text contrast at 4.5:1 or more on both the line fill and the word fill, in every theme and scheme', () => {
    const failures: Array<string> = []
    for (const theme of themeNames)
      for (const scheme of ['light', 'dark'] as const) {
        const colors = semanticColors.themes[theme][scheme]
        for (const tone of ['success', 'danger'] as const)
          for (const percent of [20, 40]) {
            const surface = mix(colors[tone], percent, colors['bg-code'])
            const ratio = ThemeColors.contrast(colors.fg, surface)
            if (ratio < 4.5) failures.push(`${theme} ${scheme} fg on ${tone} ${percent}% ${ratio.toFixed(2)}:1`)
          }
      }
    assert.deepStrictEqual(failures, [])
  })
})

describe('the phone viewer’s file row margins', () => {
  it.effect('insets the file path and place 16 px and ends Viewed 16 px from the right, only under the phone head', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = yield* fs.readFileString(path.resolve(import.meta.dirname, '../../../plugins/code-viewer/src/ui/viewer.ts'))
      assert.match(source, /const fileBarBase = \{[\s\S]*?paddingInline: 1,[\s\S]*?\} as const/u, 'the desktop file row keeps its 8 px inset')
      assert.match(source, /fileBarPhone: css\.class\(fileBarBase, \{ paddingInline: 2 \}\),/u, 'the phone file row insets both sides by 16 px')
      assert.match(source, /const checkBase = \{[\s\S]*?paddingInlineEnd: '4px',[\s\S]*?\} as const/u, 'Viewed keeps its desktop inset')
      assert.match(source, /checkPhone: css\.class\(checkBase, \{ paddingInlineEnd: '0px' \}\),/u, 'Viewed ends 16 px from the right edge on a phone')
      assert.match(source, /\.class\(phoneHead \? styles\.fileBarPhone : styles\.fileBar\)/u, 'the phone head picks the inset file row')
      assert.match(source, /\.class\(phoneHead \? styles\.checkPhone : styles\.check\)/u, 'the phone head picks the flush Viewed')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
