import { ContentHash } from '@notrecode/kernel/hash'
import type { PanelPlace } from '@notrecode/runtime-contracts/shared-panel-feed'
import type { Looking } from '@notrecode/web-plugin/shared-panel'

/**
 * A person's colour on a board: the fill of their cursor and of the name beside it, and the ink of that name. Every fill in
 * the palette stays above 4.5:1 against white — a cursor and a name read on the white a board starts on — and its ink
 * passes 4.5:1 on it; being mid tones, they read on a board in a dark theme too. One list, declared here and nowhere else:
 * the same person is drawn in it on every screen. `lookers.test.ts` proves the contrast of each.
 */
export interface Tone {
  readonly fill: string
  readonly ink: string
}

const palette: ReadonlyArray<Tone> = [
  { fill: '#dc2626', ink: '#ffffff' },
  { fill: '#c2410c', ink: '#ffffff' },
  { fill: '#b45309', ink: '#ffffff' },
  { fill: '#15803d', ink: '#ffffff' },
  { fill: '#0f766e', ink: '#ffffff' },
  { fill: '#2563eb', ink: '#ffffff' },
  { fill: '#7c3aed', ink: '#ffffff' },
  { fill: '#db2777', ink: '#ffffff' },
]

/** Out of the palette's reach (the remainder cannot), and still a colour that reads on white: a warm grey. */
const grey: Tone = { fill: '#57534e', ink: '#ffffff' }

const limit = 1e9
const bounded = (value: number) => Math.max(-limit, Math.min(limit, value))

/** What Excalidraw lists for another view: its name, its colour and what it selected. */
export interface Collaborator {
  readonly selectedElementIds?: Readonly<Record<string, true>>
  readonly username: string
  readonly color: { readonly stroke: string; readonly background: string }
  readonly id: string
  readonly socketId: string
}

/** A cursor another person points with, and the name beside it: what the board draws, at the colour the palette gave. */
export interface BoardCursor {
  /** The view drawn at, which following somebody from the list of who is here follows. */
  readonly session: string
  readonly person: string
  readonly username: string
  readonly tone: Tone
  /** Where the pointer is, in the board's own coordinates. */
  readonly point: { readonly x: number; readonly y: number }
}

/** What of Excalidraw's state says where a person is and what this screen shows of it; the editor may leave any of it out. */
export interface EditorView {
  readonly scrollX?: number
  readonly scrollY?: number
  readonly zoom?: { readonly value: number }
  readonly width?: number
  readonly height?: number
  readonly selectedElementIds?: Readonly<Record<string, boolean>>
}

/** How the board draws who else looks at it, and where they are. */
export class Lookers {
  /** Every colour a person can be drawn in, so a check reads what the palette declares. */
  static readonly tones = palette

  /** The one content hash of the person, so their colour is the same here, on a phone and on every later visit. */
  static readonly toneOf = (person: string): Tone => palette[ContentHash.of(person) % palette.length] ?? grey

  /** Somebody with no name the server could read still has a cursor. */
  static readonly nameless = 'Somebody'

  /**
   * The view of `person` this board draws them at: the newest that says where they point, else their newest, which is
   * the last one the feed listed — the same newest `viewOf` reads. `undefined` while they are not on the board.
   */
  static readonly drawnViewOf = (people: ReadonlyArray<Looking>, person: string): Looking | undefined => {
    const theirs = people.filter(each => each.person === person)
    return theirs.findLast(each => each.at?.point !== undefined) ?? theirs.at(-1)
  }

  /**
   * Each person who looks from another device, at the view they used last: somebody looking from a laptop and a phone is
   * drawn once, not twice, and this page's own other views stay out, so a phone never draws its own desktop cursor.
   */
  private static readonly drawnEachOf = (people: ReadonlyArray<Looking>): ReadonlyArray<{ readonly person: string; readonly view: Looking }> => {
    const others = people.filter(each => !each.mine)
    return [...new Set(others.map(each => each.person))].flatMap(person => {
      const view = Lookers.drawnViewOf(others, person)
      return view === undefined ? [] : [{ person, view }]
    })
  }

  /**
   * The faces Excalidraw lists: who looks, what they selected and the colour of theirs. It is given no pointer: the pale
   * pill it draws by a cursor is its own colour whoever the person is, so the board draws the cursor itself (`cursorsOf`).
   */
  static readonly collaboratorsOf = (people: ReadonlyArray<Looking>): ReadonlyMap<string, Collaborator> =>
    new Map(
      Lookers.drawnEachOf(people).map(({ person, view }) => {
        const selection = view.at?.selection
        const tone = Lookers.toneOf(person)
        const collaborator: Collaborator = {
          ...(selection === undefined ? {} : { selectedElementIds: Object.fromEntries(selection.map(id => [id, true as const])) }),
          username: view.name ?? Lookers.nameless,
          // Excalidraw's own meaning: the pill's fill, and the ink of the name on it.
          color: { background: tone.fill, stroke: tone.ink },
          id: person,
          socketId: view.session,
        }
        return [person, collaborator] as const
      }),
    )

  /** Each person who points somewhere, with their name and colour; somebody who told no point has no cursor to draw. */
  static readonly cursorsOf = (people: ReadonlyArray<Looking>): ReadonlyArray<BoardCursor> =>
    Lookers.drawnEachOf(people).flatMap(({ person, view }) => {
      const point = view.at?.point
      return point === undefined ? [] : [{ session: view.session, person, username: view.name ?? Lookers.nameless, tone: Lookers.toneOf(person), point }]
    })

  /**
   * Where a point of the board lands on the canvas, by the editor's own transform, so a cursor sits where the board drew
   * what it points at. The editor's `offsetLeft` and `offsetTop` are where the canvas stands in the page, so they are left
   * out: what this answers is measured from the canvas's own corner, where the board draws the others.
   */
  static readonly onScreen = (state: EditorView, point: { readonly x: number; readonly y: number }) => {
    const zoom = (state.zoom?.value ?? 1) > 0 ? (state.zoom?.value ?? 1) : 1
    return { x: (point.x + (state.scrollX ?? 0)) * zoom, y: (point.y + (state.scrollY ?? 0)) * zoom }
  }

  /** Where this person is on the board, in the board's coordinates, so a phone and a desktop agree. */
  static readonly placeOf = (state: EditorView, pointer: { readonly x: number; readonly y: number } | undefined): PanelPlace => {
    const zoom = (state.zoom?.value ?? 1) > 0 ? (state.zoom?.value ?? 1) : 1
    const selected = state.selectedElementIds ?? {}
    const selection = Object.keys(selected)
      .filter(id => selected[id] === true)
      .slice(0, 100)
    const { width = 0, height = 0 } = state
    return {
      ...(pointer === undefined ? {} : { point: { x: bounded(pointer.x), y: bounded(pointer.y) } }),
      ...(width > 0 && height > 0
        ? { view: { x: bounded(0 - (state.scrollX ?? 0)), y: bounded(0 - (state.scrollY ?? 0)), width: bounded(width / zoom), height: bounded(height / zoom) } }
        : {}),
      ...(selection.length === 0 ? {} : { selection }),
    }
  }

  /**
   * The view of `participant` to follow on this board when the page follows them: the newest that says where it is, else
   * their newest; `undefined` while they are not on it.
   */
  static readonly viewOf = (people: ReadonlyArray<Looking>, participant: string): Looking | undefined => {
    const theirs = people.filter(each => each.participant === participant)
    return theirs.findLast(each => each.at?.view !== undefined) ?? theirs.at(-1)
  }

  /**
   * What following a view shows: the part of the board it sees, `wait` while it has not told one yet, `gone` once it left
   * or hid where it is, which ends following.
   */
  static readonly followedView = (people: ReadonlyArray<Looking>, session: string) => {
    const found = people.find(each => each.session === session)
    if (found === undefined) return { _tag: 'Gone' } as const
    const view = found.at?.view
    return view === undefined ? ({ _tag: 'Wait' } as const) : ({ _tag: 'View', view } as const)
  }
}
