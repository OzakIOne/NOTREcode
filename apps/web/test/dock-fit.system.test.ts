import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { Created, drawn, jjIdentity, makeProject, panelsOf, pluginsOffByDefault, stateOf } from './all-kinds-session.ts'
import { openSession, pairedTools, platform, seeAttached, type Viewport, webmcpBrowser } from '@notrecode/web-testing'

/**
 * Every launcher view fits every place it can be docked (owner round 13: Agents in the left sidebar drew its empty card
 * as a dashed column one letter wide). Each kind opens in the left sidebar, the right sidebar, the right sidebar's
 * stacked lower half and the centre, and its body must keep every element inside the pane (a scroller of its own may
 * scroll), never wrap a sentence into a column under 20 ch, keep its header's controls inside the header, keep each
 * control at least 28 px tall (DESIGN.md's compact row) except the turn rail's marks and never wrap a row of filters or actions past two rows
 * (PP9: narrow is a density problem, not only an overflow one).
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/chrome-r13/dock/<kind>-<place>.png` for review.
 */

const viewport: Viewport = { name: 'desktop', width: 1280, height: 800 }

const places = [
  { name: 'left', to: (_main: string) => ({ _tag: 'Dock', side: 'left', index: 0 }) },
  { name: 'right', to: (_main: string) => ({ _tag: 'Dock', side: 'right', index: 0 }) },
  { name: 'stacked', to: (_main: string) => ({ _tag: 'DockEdge', side: 'right', edge: 'bottom' }) },
  { name: 'center', to: (main: string) => ({ _tag: 'Center', group: main }) },
] as const

const Group = Schema.Struct({ id: Schema.String, panels: Schema.Array(Schema.Struct({ kind: Schema.String })) })
const Groups = Schema.Struct({ layout: Schema.Struct({ groups: Schema.Array(Group) }) })

/**
 * What does not fit in a body, as sentences: an element past the edge of the box that clips it (a scroller of its own
 * scrolls, an ellipsis truncates on purpose), a sentence wrapped into a column under 20 ch, a control under 28 px, a
 * row of controls wrapped into more than two rows, a header control past the header's edge.
 */
const misfits = (page: Page, panel: string) =>
  Effect.promise(() =>
    page.evaluate(id => {
      const body = document.querySelector(`[data-wb-body="${id}"]`)
      if (!(body instanceof HTMLElement)) return ['no body']
      const found: Array<string> = []
      const describe = (element: Element) => {
        const text = (element.textContent ?? '').trim().replace(/\s+/gu, ' ').slice(0, 40)
        const marks = [...element.attributes].filter(attribute => attribute.name.startsWith('data-')).map(attribute => attribute.name)
        const names = ['id', 'aria-label', 'type'].flatMap(name => (element.hasAttribute(name) ? [`${name}=${element.getAttribute(name)}`] : []))
        return `<${element.localName}${[...names, ...marks.slice(0, 2)].map(mark => ` ${mark}`).join('')}> "${text}"`
      }
      const visible = (element: Element) => {
        const box = element.getBoundingClientRect()
        if (box.width === 0 || box.height === 0) return false
        const style = getComputedStyle(element)
        return style.visibility !== 'hidden' && style.display !== 'contents'
      }
      /** The nearest ancestor inside the body that clips its content, or the body. */
      const clipOf = (element: Element): Element => {
        for (let at = element.parentElement; at !== null && at !== body; at = at.parentElement) {
          const style = getComputedStyle(at)
          if (style.overflowX !== 'visible') return at
        }
        return body
      }
      const reported = new Set<Element>()
      const control = 'button, select, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), [role="button"], [role="tab"], [role="combobox"]'
      const canvas = document.createElement('canvas').getContext('2d')
      /** The width of one `ch` (a "0") in an element's own font. */
      const chOf = (style: CSSStyleDeclaration) => {
        if (canvas === null) return Number.parseFloat(style.fontSize) * 0.55
        canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        return canvas.measureText('0').width
      }
      const drawnBox = (element: Element, box: DOMRect) => {
        const style = getComputedStyle(element)
        if (!element.matches('input, textarea') || Number.parseFloat(style.borderTopWidth) > 0 || style.backgroundColor !== 'rgba(0, 0, 0, 0)') return box
        for (let at = element.parentElement; at !== null && at !== body; at = at.parentElement)
          if (Number.parseFloat(getComputedStyle(at).borderTopWidth) > 0) return at.getBoundingClientRect()
        return box
      }
      /** How many rows a wrapping row's visible children sit on: a child whose middle lies inside a row's band joins it. */
      const rowsOf = (children: ReadonlyArray<Element>) => {
        const bands: Array<{ top: number; bottom: number }> = []
        for (const child of children) {
          const box = child.getBoundingClientRect()
          // A heading only a screen reader hears is a 1 px box, not a row a person sees.
          if (box.width <= 1 || box.height <= 1) continue
          const middle = box.top + box.height / 2
          const band = bands.find(known => middle >= known.top && middle <= known.bottom)
          if (band === undefined) bands.push({ top: box.top, bottom: box.bottom })
          else {
            band.top = Math.min(band.top, box.top)
            band.bottom = Math.max(band.bottom, box.bottom)
          }
        }
        return bands.length
      }
      const heading = body.querySelector('h1, h2, h3, [data-panel-header], input, button')
      // A turn mark is a 10 px tick on the rail's timeline, not the only way to a turn: previous and next, measured below, reach the same turns at full size.
      const railMark = '[data-part="turn-rail"] [data-turn-mark]'
      const rails = new Set<Element>()
      for (const element of body.querySelectorAll('*')) {
        if (!visible(element) || element.closest('[hidden], [aria-hidden="true"], svg') !== null) continue
        if ([...reported].some(parent => parent.contains(element))) continue
        const clip = clipOf(element)
        const clipStyle = getComputedStyle(clip)
        // A block of its own that scrolls sideways (code, a wide table, a board's columns) may; the page's own scroller
        // may not, since `overflow-y: auto` makes its x axis scroll too and a row past the edge then hides off-screen.
        const scrolls = (clipStyle.overflowX === 'auto' || clipStyle.overflowX === 'scroll') && clip !== body && (heading === null || !clip.contains(heading))
        const truncates = clipStyle.textOverflow === 'ellipsis'
        const box = element.getBoundingClientRect()
        const edge = clip.getBoundingClientRect()
        if (!scrolls && !truncates && (box.right > edge.right + 1 || box.left < edge.left - 1)) {
          reported.add(element)
          found.push(`past its pane's edge by ${Math.round(Math.max(box.right - edge.right, edge.left - box.left))} px: ${describe(element)}`)
          continue
        }
        if (element.matches('input:not([type="checkbox"]):not([type="radio"]), select, textarea') && box.width < 56) {
          reported.add(element)
          found.push(`a ${Math.round(box.width)} px field: ${describe(element)}`)
          continue
        }
        // A skip link is drawn 1 px wide until it takes the focus: not a control anyone aims at. A borderless, unfilled
        // field (a token input's entry) is aimed at through the bordered box it sits in, so that box is what is measured.
        const target = element.matches(control) && box.width > 1 && box.height > 1 ? drawnBox(element, box) : null
        if (target !== null && target.height < 27.5) {
          const rail = element.matches(railMark) ? element.closest('[data-part="turn-rail"]') : null
          if (rail === null) {
            reported.add(element)
            found.push(`a ${Math.round(target.height)} px control: ${describe(element)}`)
            continue
          }
          rails.add(rail)
        }
        const own = getComputedStyle(element)
        if ((own.display === 'flex' || own.display === 'inline-flex') && own.flexWrap === 'wrap' && own.flexDirection.startsWith('row')) {
          const children = [...element.children].filter(visible)
          // A form's labelled fields stack in a narrow pane, as they should; a bar of bare controls must not.
          const controls = children.filter(child => child.localName !== 'label' && (child.matches(control) || child.querySelector(control) !== null))
          const rows = controls.length >= 3 && controls.length * 2 >= children.length ? rowsOf(children) : 0
          if (rows > 2) found.push(`${controls.length} controls wrapped into ${rows} rows: ${describe(element)}`)
        }
        const ownText = [...element.childNodes]
          .filter(node => node.nodeType === Node.TEXT_NODE)
          .map(node => node.textContent ?? '')
          .join('')
          .trim()
        if (ownText.split(/\s+/u).length < 3) continue
        const line = Number.parseFloat(own.lineHeight) || Number.parseFloat(own.fontSize) * 1.4
        const ch = chOf(own)
        // The text's own box: a heading's padding is room around it, not lines of it.
        const width = box.width - Number.parseFloat(own.paddingLeft) - Number.parseFloat(own.paddingRight)
        const height = box.height - Number.parseFloat(own.paddingTop) - Number.parseFloat(own.paddingBottom)
        if (width < ch * 20 && height > line * 2.5) {
          reported.add(element)
          found.push(`a ${Math.round(width / ch)} ch column: ${describe(element)}`)
        }
      }
      for (const rail of rails)
        for (const part of ['turn-previous', 'turn-next']) {
          const step = rail.querySelector(`[data-part="${part}"]`)
          const height = step !== null && visible(step) ? step.getBoundingClientRect().height : 0
          if (height < 27.5) found.push(`turn marks without a full-size ${part}: ${Math.round(height)} px`)
        }
      for (const header of body.querySelectorAll('[data-panel-header]')) {
        if (!visible(header)) continue
        const edge = header.getBoundingClientRect()
        for (const part of header.querySelectorAll('h1, h2, button, a, [role="group"]')) {
          if (!visible(part)) continue
          const box = part.getBoundingClientRect()
          if (box.right > edge.right + 1 || box.left < edge.left - 1) found.push(`header cuts ${describe(part)}`)
        }
      }
      return found
    }, panel),
  )

describe('web: every panel fits every dock', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'every launcher view fits the left and right sidebars, a stacked half and the centre',
      () =>
        Effect.gen(function* () {
          const off = yield* pluginsOffByDefault
          const project = yield* makeProject
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), {
            browserArgs: webmcpBrowser,
            devArgs: ['--project', project],
            env: { NOTRECODE_WEB_ENABLE: [...off, 'federation'].join(','), ...jjIdentity },
          })
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/chrome-r13/dock`, { recursive: true })
          const page = yield* open(viewport)
          const { call, request } = yield* pairedTools(page, viewport)
          const threadId = Schema.decodeUnknownSync(Created)((yield* request('threads.create', { title: 'Docked', project })).body).id
          yield* request('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text: 'One message, so thread views have a thread.' }] })
          // The stacked half needs a group above it: Usage in the right sidebar stays for the whole run.
          yield* call('page.layout.open', { kind: 'usage', to: { _tag: 'Dock', side: 'right', index: 0 } })
          const failures: Array<string> = []
          const kinds = stateOf(yield* call('page.state')).kinds
          for (const kind of kinds) {
            const params = kind.instanceKey === 'threadId' || kind.params.includes('threadId') ? { threadId } : {}
            for (const place of places) {
              const label = `${kind.id} (${place.name})`
              const state = yield* call('page.state')
              const groups = Schema.decodeUnknownSync(Groups)(state.structuredContent).layout.groups
              const main = groups.find(group => group.panels.some(panel => panel.kind === 'thread')) ?? groups[0]
              const before = new Set(panelsOf(stateOf(state)).map(panel => panel.id))
              const errorsBefore = pageErrors.length
              const opened = yield* call('page.layout.open', { kind: kind.id, params, to: place.to(main?.id ?? '') })
              if (opened.isError) {
                failures.push(`${label}: page.layout.open refused: ${opened.content[0]?.text ?? ''}`)
                continue
              }
              const panel = panelsOf(stateOf(opened)).find(candidate => candidate.kind === kind.id && !before.has(candidate.id))
              // A kind with one instance (a thread) is only shown where it already is: nothing new to place.
              if (panel === undefined) continue
              yield* call('page.layout.activate', { panel: panel.id })
              yield* seeAttached(page, `[data-wb-body="${panel.id}"]`)
              const how = yield* drawn(page, panel.id)
              if (how === 'text') for (const misfit of yield* misfits(page, panel.id)) failures.push(`${label}: ${misfit}`)
              yield* paths.shoot(page, `chrome-r13/dock/${kind.id}-${place.name}.png`)
              const errors = pageErrors.slice(errorsBefore)
              if (errors.length > 0) failures.push(`${label}: page errors: ${errors.join(' | ').slice(0, 300)}`)
              yield* call('page.layout.close', { panel: panel.id })
            }
          }
          assert.isAbove(kinds.length, 30, 'the page registers the shell and plugin kinds')
          assert.deepStrictEqual(failures, [], 'every panel fits every dock')
        }).pipe(Effect.scoped),
      // Justified: one dev process with every plugin on, then ~60 kinds opened in four places, each awaiting its body.
      900_000,
    )
  })
})
