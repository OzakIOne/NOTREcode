import { css } from '@maocode/design/css'

/**
 * Styles more than one view draws with, as compiled class strings: the extractor folds a `css.class` call only when
 * its arguments are literals or constants of the same module, so shared styles cross modules as classes, not objects.
 * Anything one view owns stays next to that view.
 */
export const srOnly = css.class({
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
})

export const inlineError = css.class({ marginTop: 0, marginInline: 0, marginBottom: 1, color: 'danger-ink', fontSize: 'sm' })

/** One line that ends in an ellipsis instead of wrapping. */
export const truncate = css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })

/**
 * A short commit, change or run id, kept on one line: an id broken across two lines reads as two ids (owner r75, the
 * revision graph's change-id column at 4.5ch). Every id chip draws with this one class, so a narrow pane tightens the
 * row instead of splitting the id.
 */
export const idText = css.class({ fontFamily: 'mono', whiteSpace: 'nowrap' })

/** The element and every control inside grow to a 44 px touch target on a phone (DESIGN.md, "Phone"). */
export const phoneTargets = css.class({
  phone: {
    '&:is(button, select), & :is(button, select), & input:not([type="checkbox"], [type="radio"], [type="hidden"])': { minWidth: '44px', minHeight: '44px' },
  },
})

/**
 * One height rule for every menu and popover (owner round 17, r17-img6): at most 400 px and half the visible window, and
 * never past the room its positioning leaves beside the anchor (`--available-height`); past that its rows scroll inside.
 * Linear's and Raycast's menus cap the same way, so a short window keeps the conversation in sight while one is open.
 */
export const popupHeight = css.class({ maxHeight: 'min(400px, 50dvh, var(--available-height, 400px))', overflowY: 'auto', overscrollBehavior: 'contain' })

/** `popupHeight` for a menu placed by hand: `room` is the space beside its anchor, `viewport` the visible height. */
export const popupMaxHeight = (input: { readonly room: number; readonly viewport: number }) =>
  Math.max(88, Math.min(input.room, 400, Math.round(input.viewport / 2)))

/** The tabs of the Settings dialog: Plugins and Usage. */
export const settingsPanel = css.class({ display: 'flex', flexDirection: 'column', gap: 3, paddingTop: 1 })

export const settingsNote = css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' })

const metaSep = css.class({ flex: 'none', marginInline: 0.5, color: 'fg-subtle' })

/**
 * A meta line's one joiner ("You · now · commit 373bd54b"): `Meta.sep` is the `·`'s class, the same 4 px on each side
 * wherever it sits, so no line spaces one joint wider than the next; its line sets no gap of its own.
 */
export class Meta {
  static readonly sep: string = metaSep

  /** Interleaves a line's pieces with a separator the caller draws (with `Meta.sep`), dropping the empty ones. */
  static readonly join = <A, B>(pieces: ReadonlyArray<A | null>, separator: (index: number) => B): Array<A | B> =>
    pieces.filter((piece): piece is A => piece !== null).flatMap((piece, index): Array<A | B> => (index === 0 ? [piece] : [separator(index), piece]))
}

/** Joins class strings; a `false` entry is a style that does not apply. Joined classes must not set the same property. */
export const classes = (...names: ReadonlyArray<string | false>): string => names.filter(name => name !== false).join(' ')

/** The six identity tints (DESIGN's identity job): a slot's ink on its own wash, set by the theme. */
const identityTints = [
  css.class({ backgroundColor: 'agent-1-subtle', color: 'agent-1' }),
  css.class({ backgroundColor: 'agent-2-subtle', color: 'agent-2' }),
  css.class({ backgroundColor: 'agent-3-subtle', color: 'agent-3' }),
  css.class({ backgroundColor: 'agent-4-subtle', color: 'agent-4' }),
  css.class({ backgroundColor: 'agent-5-subtle', color: 'agent-5' }),
  css.class({ backgroundColor: 'agent-6-subtle', color: 'agent-6' }),
]

const identityTile = css.class({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: 'none',
  width: '20px',
  height: '20px',
  borderRadius: 'full',
  fontSize: '3xs',
  fontWeight: 'semibold',
  lineHeight: 'none',
  // An agent's tile is square-cornered, a person's round: the same tint, a different shape, never a placeholder.
  '&[data-agent="true"]': { borderRadius: 'sm' },
})

/**
 * Whose a row is, at a glance: a filled 20 px tile with the name's initial, tinted by a stable hash of the participant id
 * so one author keeps one colour on every surface (the Questions panel, its thread card, an agent's directory tile).
 */
export class Identity {
  static readonly tints: ReadonlyArray<string> = identityTints

  /** The tint slot of a participant id or handle: a stable hash, so it is the same everywhere it is drawn. */
  static readonly tone = (id: string): number => [...id].reduce((hash, char) => (hash * 31 + (char.codePointAt(0) ?? 0)) % 9_973, 7) % identityTints.length

  /** A participant id (`agent:coder`, `person:ada`) or a plain name as its tile reads it. */
  static readonly of = (id: string) => ({
    agent: id.startsWith('agent:'),
    initial: id
      .replace(/^(agent|person):/u, '')
      .slice(0, 1)
      .toUpperCase(),
    className: classes(identityTile, identityTints[Identity.tone(id)] ?? ''),
  })
}
