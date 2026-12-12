import { css } from '@notrecode/design/css'

/**
 * The styles and the link rule the Markdown renderer draws (`views/markdown-view.ts` → `markdown.ts`): the blocks
 * themselves come from the one parse in `@notrecode/runtime-contracts/markdown`, so the terminal and the page draw the
 * same shapes. No framework here.
 */

/**
 * Inline code as DSH draws it (dshfiles `ui-styles/src/transcript.css`): a 0.9 em chip with a 4 px radius and no border
 * that flows with the sentence, and a chip a line break splits keeps its fill and edges on both lines.
 */
export const codeSpan = css.class({
  borderRadius: 'sm',
  backgroundColor: 'bg-muted',
  fontFamily: 'mono',
  fontSize: 'code',
  paddingInline: 0.5,
  boxDecorationBreak: 'clone',
  $raw: { WebkitBoxDecorationBreak: 'clone' },
})

export const headingStyle = css.class({ fontWeight: 'semibold' })
export const topHeadingStyle = css.class({ fontWeight: 'semibold', fontSize: 'heading' })

/** A fenced block, hairline and all: the bar above the code shares the frame's border, so the two read as one block. */
export const codeFrame = css.class({
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'lg',
  backgroundColor: 'bg-code',
  overflow: 'hidden',
})

/** The bar's end: the plugins' buttons (`CodeBlockAction`), then Copy. */
export const codeActions = css.class({ display: 'flex', alignItems: 'center', gap: 1 })

/** The bar over a code block: its language on the left, its buttons and Copy on the right. */
export const codeBar = css.class({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 1,
  paddingBlock: 0.5,
  paddingInline: 1,
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border',
  color: 'fg-muted',
  fontFamily: 'mono',
  fontSize: '2xs',
})

export const codeBlock = css.class({
  paddingBlock: 1.5,
  paddingInline: 1.75,
  overflowX: 'auto',
  fontFamily: 'mono',
  fontSize: 'sm',
  lineHeight: 'code',
  '& code': { font: 'inherit' },
})

/** DSH's links: the accent at medium weight, a dotted underline only under the pointer or the focus. */
export const linkStyle = css.class({
  color: 'accent-ink',
  fontWeight: 'medium',
  textDecoration: 'none',
  textUnderlineOffset: '3px',
  _hover: { textDecorationLine: 'underline', textDecorationStyle: 'dotted' },
  _focusVisible: { textDecorationLine: 'underline', textDecorationStyle: 'dotted' },
  '& code': { color: 'inherit' },
})

/**
 * A table's frame: the scroller below it stays inside the prose column, and a table wider than the column fades at this
 * frame's right edge, so a phone reads "there is more" instead of "the table stops here".
 */
export const tableFrame = css.class({
  position: 'relative',
  maxWidth: '100%',
  '&::after': {
    content: '""',
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: '20px',
    pointerEvents: 'none',
    $raw: { backgroundImage: 'linear-gradient(to right, transparent, var(--notre-color-bg))' },
  },
})

export const tableScroll = css.class({
  maxWidth: '100%',
  overflowX: 'auto',
  phone: { fontSize: 'sm' },
})

export const tableStyle = css.class({
  borderCollapse: 'collapse',
  width: 'max-content',
  minWidth: '100%',
  fontSize: 'sm',
  lineHeight: 'code',
})

const cellBase = {
  paddingBlock: 0.75,
  paddingInline: 1.25,
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border',
  verticalAlign: 'top',
} as const

export const cell = {
  left: css.class(cellBase, { textAlign: 'left' }),
  center: css.class(cellBase, { textAlign: 'center' }),
  right: css.class(cellBase, { textAlign: 'right' }),
}

// yumcss 0.1.0 leaves a css() call to the runtime when a style constant it reads is also used elsewhere: spelled out here.
const headerBase = {
  paddingBlock: 0.75,
  paddingInline: 1.25,
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border-strong',
  verticalAlign: 'top',
  color: 'fg-muted',
  fontWeight: 'medium',
} as const

export const headerCell = {
  left: css.class(headerBase, { textAlign: 'left' }),
  center: css.class(headerBase, { textAlign: 'center' }),
  right: css.class(headerBase, { textAlign: 'right' }),
}

/**
 * The container `markdownView` draws into: block spacing, lists, quotes and tables, on DSH's reading rhythm (dshfiles
 * `AssistantMarkdown.module.css`): 12 px between blocks, a heading 24 px under the block above and 8 px over its own,
 * bold at 600, list items 4 px apart behind muted markers.
 */
export const prose = css.class({
  overflowWrap: 'anywhere',
  '& > *': { margin: 0, marginBottom: 1.5 },
  '& > [data-markdown-heading]': { marginTop: 3, marginBottom: 1 },
  '& > [data-markdown-heading]:first-child': { marginTop: 0 },
  '& > :last-child': { marginBottom: 0 },
  '& strong': { fontWeight: 'semibold' },
  '& strong code': { fontWeight: 'normal' },
  '& ul, & ol': { $raw: { paddingLeft: '1.25em' } },
  '& li + li': { marginTop: 0.5 },
  // DSH: a nested list opens 12 px under its item's text and closes on the 4 px item gap; a nested bullet is a circle.
  '& li > ul, & li > ol': { marginTop: 1.5, marginBottom: 0 },
  '& li ul': { listStyleType: 'circle' },
  '& li::marker': { color: 'fg-muted' },
  '& blockquote': { paddingLeft: 1.5, borderLeftWidth: '3px', borderLeftStyle: 'solid', borderLeftColor: 'border-strong', color: 'fg-muted' },
})

type LinkTarget =
  | { readonly _tag: 'External'; readonly href: string }
  | { readonly _tag: 'Path'; readonly path: string; readonly line: number | undefined }
  | { readonly _tag: 'Blocked' }

const httpUrl = /^https?:\/\//iu
const scheme = /^[a-z][a-z0-9+.-]*:/iu

/** A line a path names after it, as editors and GitHub write one: `src/a.ts:42`, `src/a.ts#L42`. */
const pathLine = /^(.+?)(?::(\d+)|#L(\d+))$/u

/**
 * Only `http(s)` becomes a link. A relative path is a workspace file, with the line it names (`:42`, `#L42`): the page
 * draws it through a plugin's opener, or as code when none claims it. Any other scheme (`javascript:`, `data:`,
 * `file:`) is refused rather than drawn as a dead or active link.
 */
export const linkTarget = (raw: string): LinkTarget => {
  const url = raw.trim()
  if (httpUrl.test(url)) {
    try {
      new URL(url)
      return { _tag: 'External', href: url }
    } catch {
      return { _tag: 'Blocked' }
    }
  }
  if (url === '' || url.startsWith('#') || url.startsWith('//') || scheme.test(url)) return { _tag: 'Blocked' }
  const located = pathLine.exec(url)
  const line = Number(located?.[2] ?? located?.[3] ?? 0)
  return located === null || line === 0 ? { _tag: 'Path', path: url, line: undefined } : { _tag: 'Path', path: located[1] ?? url, line }
}
