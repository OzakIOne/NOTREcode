import type { Looking } from '@notrecode/web-plugin/shared-panel'
import { type BoardCursor, type EditorView, Lookers } from './lookers.ts'

/**
 * Who else points where, over the editor. Excalidraw 0.18 paints a collaborator's cursor and name in a colour it picks
 * itself (`getClientColor`, always `hsl(hue, 100%, 83%)`, whoever the person is) and ignores the colour it is handed: on
 * white that pill reads at about 1.2:1. So the board hands it no pointer and draws the two here, in the palette's colour,
 * where the presence it already carries says each one is (plans/work/pages-that-remember.md, slice 4a).
 */

/** The layer of other people's cursors: `place` draws where everybody points now, `remove` takes the layer away. */
export interface Cursors {
  readonly place: (people: ReadonlyArray<Looking>, view: EditorView) => void
  readonly remove: () => void
}

const svgNamespace = 'http://www.w3.org/2000/svg'
/** Excalidraw's own pointer: 11 px wide and 14 tall, its tip on the point. */
const arrow = 'M0 0 L0 14 L4 9 L11 8 Z'

/** A pointer arrow in the person's colour, on a white halo so it reads on a dark board too. */
const arrowOf = () => {
  const root = document.createElementNS(svgNamespace, 'svg')
  root.setAttribute('viewBox', '-2 -2 18 20')
  root.setAttribute('width', '18')
  root.setAttribute('height', '20')
  root.setAttribute('aria-hidden', 'true')
  const shape = (part: string, width: string) => {
    const path = document.createElementNS(svgNamespace, 'path')
    path.setAttribute('d', arrow)
    path.setAttribute('stroke-width', width)
    path.setAttribute('class', part)
    return path
  }
  // The halo first, wider than the arrow, as the editor's own cursor draws it.
  root.append(shape('board-cursor-halo', '6'), shape('board-cursor-arrow', '2'))
  return root
}

export const drawCursors = (host: Element): Cursors => {
  const layer = document.createElement('div')
  layer.dataset['boardCursors'] = ''
  // What it draws is already said in Excalidraw's list of who is here, in words a reader gets.
  layer.setAttribute('aria-hidden', 'true')
  host.append(layer)
  const rows = new Map<string, { readonly node: HTMLDivElement; readonly name: HTMLSpanElement }>()

  const rowFor = (session: string) => {
    const known = rows.get(session)
    if (known !== undefined) return known
    const node = document.createElement('div')
    node.dataset['boardCursor'] = session
    const name = document.createElement('span')
    name.className = 'board-cursor-name'
    node.append(arrowOf(), name)
    layer.append(node)
    const made = { node, name }
    rows.set(session, made)
    return made
  }

  const placeOne = (cursor: BoardCursor, view: EditorView) => {
    const row = rowFor(cursor.session)
    row.name.textContent = cursor.username
    row.node.style.setProperty('--board-cursor-fill', cursor.tone.fill)
    row.node.style.setProperty('--board-cursor-ink', cursor.tone.ink)
    const at = Lookers.onScreen(view, cursor.point)
    row.node.style.transform = `translate(${String(at.x)}px, ${String(at.y)}px)`
    // A name that would run over the board's edge goes on the other side of the cursor, as the editor's own does, so it
    // is always read whole: beside the point, or above it, and never cut off.
    const beside = row.name.offsetWidth + 10
    const below = row.name.offsetHeight + 14
    const move = (side: 'left' | 'top', value: number) => {
      const next = `${String(value)}px`
      if (row.name.style[side] !== next) row.name.style[side] = next
    }
    move('left', beside > layer.clientWidth - at.x ? -beside : 10)
    move('top', below > layer.clientHeight - at.y ? -row.name.offsetHeight - 6 : 14)
  }

  return {
    place: (people, view) => {
      // The editor renders its own tree into this element: a layer it took out while mounting comes back before drawing.
      if (!layer.isConnected) host.append(layer)
      const drawn = Lookers.cursorsOf(people)
      const here = new Set(drawn.map(cursor => cursor.session))
      for (const cursor of drawn) placeOne(cursor, view)
      // Somebody who left the board, or hid where they are, takes their cursor with them.
      for (const [session, row] of rows) {
        if (here.has(session)) continue
        row.node.remove()
        rows.delete(session)
      }
    },
    remove: () => {
      rows.clear()
      layer.remove()
    },
  }
}
