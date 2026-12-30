import { css } from '@notrecode/design/css'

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

/** The element and every control inside grow to the `tap` touch seat (44 px) on a phone (DESIGN.md, "Phone"). */
export const phoneTargets = css.class({
  phone: {
    '&:is(button, select), & :is(button, select), & input:not([type="checkbox"], [type="radio"], [type="hidden"])': { minWidth: 'tap', minHeight: 'tap' },
  },
})

/**
 * One height rule for every menu and popover (owner round 17, r17-img6): at most 400 px and half the visible window, and
 * never past the room its positioning leaves beside the anchor (`--available-height`); past that its rows scroll inside.
 * Linear's and Raycast's menus cap the same way, so a short window keeps the conversation in sight while one is open.
 */
export const popupHeight = css.class({ maxHeight: 'min(400px, 50dvh, var(--available-height, 400px))', overflowY: 'auto', overscrollBehavior: 'contain' })

/**
 * A menu of actions on a phone: a sheet from the bottom, the whole width, over the page the `:popover-open` backdrop dims, so its rows are under the
 * thumb wherever the control that opened it is. Joined after the menu's own popup class; a wide page draws nothing of it.
 */
export const menuSheet = css.class({
  phone: {
    position: 'fixed',
    right: 0,
    left: 0,
    bottom: 0,
    minWidth: 0,
    maxHeight: '80dvh',
    paddingInline: 1,
    borderBottomWidth: 0,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    borderTopLeftRadius: 'xl',
    borderTopRightRadius: 'xl',
    $raw: { paddingBottom: 'max(12px, env(safe-area-inset-bottom))' },
    '&::before': {
      content: '""',
      flex: 'none',
      alignSelf: 'center',
      width: '36px',
      height: '4px',
      marginBlock: 1,
      borderRadius: 'full',
      backgroundColor: 'border-strong',
    },
  },
})

/** `popupHeight` for a menu placed by hand: `room` is the space beside its anchor, `viewport` the visible height. */
export const popupMaxHeight = (input: { readonly room: number; readonly viewport: number }) =>
  Math.max(88, Math.min(input.room, 400, Math.round(input.viewport / 2)))

/** The tabs of the Settings dialog: Plugins and Usage. */
export const settingsPanel = css.class({ display: 'flex', flexDirection: 'column', gap: 3, paddingTop: 1 })

export const settingsNote = css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' })

/** Joins class strings; a `false` entry is a style that does not apply. Joined classes must not set the same property. */
export const classes = (...names: ReadonlyArray<string | false>): string => names.filter(name => name !== false).join(' ')
