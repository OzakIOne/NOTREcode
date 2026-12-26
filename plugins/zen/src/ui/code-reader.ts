/* oxlint-disable antislop/no-export-bag -- Zen changes reader parser and view helper */

import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { classes } from '@notrecode/web-plugin/design'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { zenStyles } from './zen-styles.ts'

type ParsedDiffLineKind = 'add' | 'del' | 'context' | 'hunk'

export interface ParsedDiffLine {
  readonly oldLine: number | null
  readonly newLine: number | null
  readonly kind: ParsedDiffLineKind
  readonly text: string
}

export interface ParsedDiffFile {
  readonly path: string
  readonly additions: number
  readonly deletions: number
  readonly lines: ReadonlyArray<ParsedDiffLine>
}

interface MutableDiffFile {
  path: string
  additions: number
  deletions: number
  lines: Array<ParsedDiffLine>
}

const stripPathPrefix = (raw: string): string => {
  const withoutMeta = raw.split('\t')[0] ?? raw
  const cleaned = withoutMeta.trim()
  if (cleaned === '/dev/null') return ''
  if (cleaned.startsWith('a/') || cleaned.startsWith('b/')) return cleaned.slice(2)
  return cleaned
}

export const parseUnifiedDiff = (patch: string): ReadonlyArray<ParsedDiffFile> => {
  const files: Array<MutableDiffFile> = []
  let current: MutableDiffFile | null = null
  let oldLine = 0
  let newLine = 0
  let oldPath = ''

  const ensureFile = (path: string): MutableDiffFile => {
    if (current !== null) return current
    current = { path, additions: 0, deletions: 0, lines: [] }
    files.push(current)
    return current
  }

  for (const rawLine of patch.split(/\r?\n/u)) {
    if (rawLine.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/u.exec(rawLine)
      const path = match?.[2] ?? 'unknown'
      current = { path, additions: 0, deletions: 0, lines: [] }
      files.push(current)
      oldPath = ''
      oldLine = 0
      newLine = 0
      continue
    }
    if (rawLine.startsWith('--- ')) {
      if (current !== null && current.lines.length > 0) current = null
      oldPath = stripPathPrefix(rawLine.slice(4))
      continue
    }
    if (rawLine.startsWith('+++ ')) {
      const nextPath = stripPathPrefix(rawLine.slice(4))
      const resolved = nextPath !== '' ? nextPath : oldPath !== '' ? oldPath : 'unknown'
      const file = ensureFile(resolved)
      if (file.lines.length === 0) file.path = resolved
      continue
    }
    if (rawLine.startsWith('@@')) {
      const file = ensureFile(current?.path ?? 'unknown')
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(rawLine)
      if (match !== null) {
        oldLine = Number(match[1])
        newLine = Number(match[2])
      }
      file.lines.push({ oldLine: null, newLine: null, kind: 'hunk', text: rawLine })
      continue
    }
    if (current === null) continue
    if (rawLine.startsWith('\\')) continue
    if (
      rawLine.startsWith('index ') ||
      rawLine.startsWith('new file mode') ||
      rawLine.startsWith('deleted file mode') ||
      rawLine.startsWith('similarity index') ||
      rawLine.startsWith('rename from') ||
      rawLine.startsWith('rename to') ||
      rawLine.startsWith('old mode') ||
      rawLine.startsWith('new mode') ||
      rawLine.startsWith('Binary files')
    ) {
      continue
    }
    if (rawLine.startsWith('+')) {
      current.lines.push({ oldLine: null, newLine, kind: 'add', text: rawLine.slice(1) })
      current.additions += 1
      newLine += 1
      continue
    }
    if (rawLine.startsWith('-')) {
      current.lines.push({ oldLine, newLine: null, kind: 'del', text: rawLine.slice(1) })
      current.deletions += 1
      oldLine += 1
      continue
    }
    if (rawLine.startsWith(' ')) {
      current.lines.push({ oldLine, newLine, kind: 'context', text: rawLine.slice(1) })
      oldLine += 1
      newLine += 1
    }
  }

  return files
}

export interface OutlineSymbol {
  readonly name: string
  readonly line: number
  readonly kind: string
}

const outlinePatterns: ReadonlyArray<{ readonly kind: string; readonly pattern: RegExp }> = [
  { kind: 'function', pattern: /(?:^|\s)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/u },
  { kind: 'class', pattern: /(?:^|\s)(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/u },
  { kind: 'interface', pattern: /(?:^|\s)(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/u },
  { kind: 'type', pattern: /(?:^|\s)(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/u },
  { kind: 'const', pattern: /(?:^|\s)(?:export\s+)?const\s+([A-Za-z_$][\w$]*)/u },
]

export const extractOutline = (file: ParsedDiffFile): ReadonlyArray<OutlineSymbol> => {
  const symbols: Array<OutlineSymbol> = []
  for (const line of file.lines) {
    if (line.kind === 'hunk' || line.kind === 'del') continue
    const lineNumber = line.newLine ?? line.oldLine
    if (lineNumber === null) continue
    for (const { kind, pattern } of outlinePatterns) {
      const match = pattern.exec(line.text)
      if (match === null) continue
      const name = match[1]
      if (name === undefined || name === '') continue
      symbols.push({ name, line: lineNumber, kind })
      break
    }
  }
  return symbols
}

export type CodeReaderMode = 'code' | 'files' | 'outline' | 'review'

export type ReviewDecision = 'request-changes' | 'accept' | 'reject'

export interface CodeReaderAnnotation {
  readonly id?: string
  readonly file: string | null
  readonly line: number | null
  readonly quote: string
  readonly note: string
  readonly sent?: boolean
}

interface CodeReaderLineRef {
  readonly file: string
  readonly line: number
  readonly quote: string
}

export interface SymbolInspectionState {
  readonly name: string
  readonly file: string
  readonly line: number
  readonly side?: 'head' | 'base'
  readonly loading: boolean
  readonly hover: string | null
  readonly note: string | null
  readonly hint: string | null
  readonly definition: { readonly path: string; readonly line: number } | null
  readonly references: ReadonlyArray<{ readonly path: string; readonly line: number; readonly preview: string }>
  readonly untrustedFork: boolean
}

interface ExternalFileView {
  readonly path: string
  readonly text: string
  readonly line: number
  readonly loading: boolean
  readonly note: string | null
}

interface ReaderBackTarget {
  readonly file: string
  readonly line: number
}

export interface CodeReaderOptions<Msg> {
  readonly patch: string
  readonly mode?: CodeReaderMode
  readonly activeFile?: string
  readonly highlightLine?: number | null
  readonly viewed?: ReadonlyArray<string>
  readonly query?: string
  readonly externalFile?: ExternalFileView | null
  readonly backStack?: ReadonlyArray<ReaderBackTarget>
  readonly annotations?: ReadonlyArray<CodeReaderAnnotation>
  readonly symbolInspection?: SymbolInspectionState | null
  readonly onModeChange: (mode: CodeReaderMode) => Msg
  readonly onSelectFile: (path: string) => Msg
  readonly onToggleViewed: (path: string) => Msg
  readonly onQueryChange?: (query: string) => Msg
  readonly onClose: () => Msg
  readonly onAnnotateLine: (input: CodeReaderLineRef) => Msg
  readonly onInspectAnnotation?: (id: string) => Msg
  readonly onReviewDecision: (decision: ReviewDecision) => Msg
  readonly onJumpToLine?: (input: CodeReaderLineRef) => Msg
  readonly onJumpToLocation?: (input: { readonly path: string; readonly line: number; readonly inPatch: boolean }) => Msg
  readonly onReturnFromJump?: () => Msg
  readonly onInspectSymbol?: (input: {
    readonly file: string
    readonly line: number
    readonly col: number
    readonly name: string
    readonly side: 'head' | 'base'
  }) => Msg
  readonly onDismissSymbol?: () => Msg
  readonly onTrustFork?: () => Msg
}

const diffSign = (kind: ParsedDiffLineKind): string => (kind === 'add' ? '+' : kind === 'del' ? '−' : ' ')

const readerStyles = {
  modeStrip: css.class({ display: 'flex', flex: 'none' }),
  codeRow: css.class({
    display: 'grid',
    gridTemplateColumns: '3.5em 1.25em minmax(0, 1fr)',
    alignItems: 'stretch',
    color: 'fg-muted',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    '&[data-kind="add"]': { backgroundColor: 'success-subtle', color: 'success-ink' },
    '&[data-kind="del"]': { backgroundColor: 'danger-subtle', color: 'danger-ink' },
    '&[data-kind="hunk"]': {
      gridTemplateColumns: 'minmax(0, 1fr)',
      paddingInline: 1,
      paddingBlock: 0.5,
      backgroundColor: 'bg-muted',
      color: 'accent-ink',
      fontSize: '2xs',
    },
  }),
  gutter: css.class({
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'flex-end',
    gap: 0.25,
    borderInlineEndWidth: '1px',
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: 'border',
    userSelect: 'none',
  }),
  lineNumber: css.class({
    flex: '1 1 auto',
    alignSelf: 'stretch',
    margin: 0,
    paddingBlock: 0.25,
    paddingInline: 0.5,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    fontFamily: 'mono',
    fontSize: 'inherit',
    lineHeight: 'inherit',
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'end',
    cursor: 'pointer',
    _active: { color: 'accent-ink' },
  }),
  sign: css.class({ paddingBlock: 0.25, textAlign: 'center', userSelect: 'none', opacity: 0.8 }),
  code: css.class({ paddingBlock: 0.25, paddingInlineStart: '2ch', paddingInlineEnd: '8px', textIndent: '-2ch', minWidth: 0 }),
  annotatedDot: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    flex: 'none',
    width: '14px',
    height: '14px',
    padding: 0,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'accent',
    borderRadius: 'full',
    backgroundColor: 'accent',
    color: 'transparent',
    cursor: 'pointer',
    '&[data-sent="true"]': { borderStyle: 'dotted', borderColor: 'border-strong', backgroundColor: 'transparent' },
  }),
  symbolButton: css.class({
    display: 'inline',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'inherit',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    lineHeight: 'inherit',
    cursor: 'pointer',
    borderRadius: 'sm',
    _hover: { color: 'accent-ink' },
    _active: { backgroundColor: 'bg-muted' },
  }),
  highlightedRow: css.class({
    outlineWidth: '1px',
    outlineStyle: 'solid',
    outlineColor: 'accent',
    backgroundColor: 'bg-muted',
  }),
  navFooter: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 0.5,
    flex: 'none',
    paddingTop: 0.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
}

const readerModes: ReadonlyArray<{ readonly value: CodeReaderMode; readonly label: string }> = [
  { value: 'code', label: 'Code' },
  { value: 'files', label: 'Files' },
  { value: 'outline', label: 'Outline' },
  { value: 'review', label: 'Review' },
]

const reviewDecisions: ReadonlyArray<{ readonly decision: ReviewDecision; readonly label: string; readonly hint: string; readonly className: string }> = [
  { decision: 'request-changes', label: 'Request changes', hint: 'Sends your comments to the thread', className: zenStyles.actionSecondary },
  { decision: 'accept', label: 'Accept', hint: 'The change can be merged', className: zenStyles.actionPrimary },
  { decision: 'reject', label: 'Reject', hint: 'The change is set aside', className: zenStyles.actionDangerGhost },
]

const identifierPatternGlobal = /[A-Za-z_$][\w$]{2,}/gu
const skippedKeywords = new Set([
  'const',
  'let',
  'var',
  'function',
  'return',
  'import',
  'export',
  'from',
  'type',
  'interface',
  'class',
  'async',
  'await',
  'true',
  'false',
  'null',
  'undefined',
  'new',
  'for',
  'while',
  'switch',
  'case',
  'break',
  'continue',
  'default',
  'else',
  'try',
  'catch',
  'finally',
  'throw',
  'typeof',
  'void',
  'readonly',
])

export const renderCodeReader = <Msg>(h: Html.H<Msg>, options: CodeReaderOptions<Msg>) => {
  const files = parseUnifiedDiff(options.patch)
  const activeIndex = Math.max(
    0,
    files.findIndex(file => file.path === options.activeFile),
  )
  const active = files[activeIndex]
  const mode = options.mode ?? 'code'
  const viewed = options.viewed ?? []
  const query = options.query ?? ''
  const queryLower = query.trim().toLowerCase()
  const highlightLine = options.highlightLine ?? null
  const externalFile = options.externalFile ?? null
  const backStack = options.backStack ?? []
  const annotations = options.annotations ?? []
  const symbolInspection = options.symbolInspection ?? null
  const outline = active === undefined ? [] : extractOutline(active)
  const glyph = (mask: string) => h.span.attr('aria-hidden', 'true').class(mask)
  const viewedCount = files.filter(file => viewed.includes(file.path)).length

  const modeLabel = (entry: { readonly value: CodeReaderMode; readonly label: string }): string => {
    if (entry.value === 'files') return `Files (${String(files.length)})`
    if (entry.value === 'outline') return `Outline (${String(outline.length)})`
    return entry.label
  }

  const modeButton = (entry: { readonly value: CodeReaderMode; readonly label: string }) =>
    h.button
      .key(entry.value)
      .attr('type', 'button')
      .attr('data-zen-reader-mode', entry.value)
      .attr('aria-pressed', mode === entry.value ? 'true' : 'false')
      .class(zenStyles.segment)
      .on('click', () => options.onModeChange(entry.value))
      .children(modeLabel(entry))

  const modeStrip = h.div.class(readerStyles.modeStrip).children(
    h.div
      .class(zenStyles.segmented)
      .attr('role', 'group')
      .attr('aria-label', 'Reader mode')
      .children(...readerModes.map(modeButton)),
  )

  const filePath = externalFile !== null ? externalFile.path : (active?.path ?? 'Changes')
  const fileName = filePath.split('/').at(-1) ?? filePath
  const fileDirectory = filePath.slice(0, filePath.length - fileName.length).replace(/\/$/u, '')
  const additions = active?.additions ?? 0
  const deletions = active?.deletions ?? 0
  const isViewed = active !== undefined && viewed.includes(active.path)
  const summary =
    externalFile !== null
      ? 'Not changed, read as it is'
      : files.length > 0
        ? `File ${String(activeIndex + 1)} of ${String(files.length)} · +${String(additions)} -${String(deletions)} · ${String(viewedCount)} of ${String(files.length)} viewed`
        : `+${String(additions)} -${String(deletions)}`

  const lastBack = backStack.at(-1)
  const backBreadcrumb =
    lastBack !== undefined && options.onReturnFromJump !== undefined
      ? h.button
          .attr('type', 'button')
          .attr('id', 'zen-reader-back')
          .class(zenStyles.ghostControl)
          .on('click', options.onReturnFromJump)
          .children(glyph(iconMasks.arrowLeft), `Back to ${lastBack.file}:${String(lastBack.line)}`)
      : null

  const header = h.div.class(zenStyles.diffHead).children(
    h.div.class(zenStyles.detailTitleWrap).children(h.h2.class(zenStyles.diffTitle).attr('title', filePath).children(fileName),
      h.span.class(zenStyles.detailMeta).children(fileDirectory === '' ? summary : `${fileDirectory} · ${summary}`),),
    externalFile === null &&
      active !== undefined &&
      h.label.class(zenStyles.ghostControl).children(
        h.input
          .attr('type', 'checkbox')
          .attr('data-zen-viewed', active.path)
          .checked(isViewed)
          .on('change', () => options.onToggleViewed(active.path)),
        'Viewed',
      ),
    h.button
      .attr('type', 'button')
      .attr('id', 'zen-diff-close')
      .attr('aria-label', 'Close changes')
      .class(zenStyles.iconButton)
      .on('click', options.onClose)
      .children(glyph(iconMasks.close)),
  )

  const lineAnnotation = (path: string, line: number): CodeReaderAnnotation | undefined =>
    annotations.find(annotation => annotation.file === path && annotation.line === line)

  const lineNumberButton = (path: string, lineNumber: number, quote: string) =>
    h.button
      .attr('type', 'button')
      .attr('data-zen-diff-line', String(lineNumber))
      .attr('aria-label', `Annotate line ${String(lineNumber)}`)
      .class(readerStyles.lineNumber)
      .on('click', () => options.onAnnotateLine({ file: path, line: lineNumber, quote }))
      .children(String(lineNumber))

  const lineText = (path: string, line: ParsedDiffLine, lineNumber: number | null) => {
    const rawText = line.text === '' ? ' ' : line.text
    const onInspectSymbol = options.onInspectSymbol
    if (line.kind === 'hunk' || lineNumber === null || onInspectSymbol === undefined) return rawText
    const side: 'head' | 'base' = line.kind === 'del' ? 'base' : 'head'
    const parts: Array<string | ReturnType<typeof h.button.children>> = []
    let cursor = 0
    for (const match of line.text.matchAll(identifierPatternGlobal)) {
      const name = match[0]
      const index = match.index
      if (index === undefined || skippedKeywords.has(name)) continue
      if (index > cursor) parts.push(line.text.slice(cursor, index))
      const col = index + 1
      parts.push(
        h.button
          .key(`sym-${String(index)}`)
          .attr('type', 'button')
          .attr('data-zen-symbol', name)
          .attr('data-zen-symbol-file', path)
          .attr('data-zen-symbol-line', String(lineNumber))
          .attr('data-zen-symbol-col', String(col))
          .attr('data-zen-symbol-side', side)
          .attr('aria-label', `Inspect symbol ${name}`)
          .class(readerStyles.symbolButton)
          .on('click', () => onInspectSymbol({ file: path, line: lineNumber, col, name, side }))
          .children(name),
      )
      cursor = index + name.length
    }
    if (parts.length === 0) return rawText
    if (cursor < line.text.length) parts.push(line.text.slice(cursor))
    return h.span.children(...parts)
  }

  const codeRow = (path: string, line: ParsedDiffLine, index: number) => {
    const lineNumber = line.newLine ?? line.oldLine
    const existingAnnotation = lineNumber === null ? undefined : lineAnnotation(path, lineNumber)
    const isHighlighted = lineNumber !== null && highlightLine === lineNumber
    const onInspectAnnotation = options.onInspectAnnotation
    const rowClass = readerStyles.codeRow
    const row = h.div
      .key(`${path}:${String(index)}`)
      .attr('data-kind', line.kind)
      .attr('data-zen-diff-row', lineNumber === null ? 'hunk' : String(lineNumber))
      .attr('data-zen-highlight', isHighlighted ? 'true' : 'false')
      .class(isHighlighted ? classes(rowClass, readerStyles.highlightedRow) : rowClass)
    if (lineNumber === null) return row.children(line.text)
    const annotatedDot =
      existingAnnotation !== undefined &&
      (onInspectAnnotation !== undefined && existingAnnotation.id !== undefined
        ? h.button
            .attr('type', 'button')
            .attr('data-zen-annotated', existingAnnotation.id)
            .attr('data-sent', existingAnnotation.sent === true ? 'true' : 'false')
            .attr('aria-label', 'View annotation')
            .class(readerStyles.annotatedDot)
            .on('click', () => onInspectAnnotation(existingAnnotation.id ?? ''))
            .children('•')
        : h.span
            .attr('data-zen-annotated', '')
            .attr('data-sent', existingAnnotation.sent === true ? 'true' : 'false')
            .attr('aria-hidden', 'true')
            .class(readerStyles.annotatedDot))
    return row.children(
      h.div.class(readerStyles.gutter).children(annotatedDot, lineNumberButton(path, lineNumber, line.text)),
      h.span.attr('aria-hidden', 'true').class(readerStyles.sign).children(diffSign(line.kind)),
      h.span.class(readerStyles.code).children(lineText(path, line, lineNumber)),
    )
  }

  const externalCodeView = (ext: ExternalFileView) => {
    if (ext.loading) return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children(`Loading ${ext.path}…`))
    if (ext.note !== null && ext.text === '') return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children(ext.note))
    const lines = ext.text.split(/\r?\n/u).map((text, idx): ParsedDiffLine => ({
      oldLine: idx + 1,
      newLine: idx + 1,
      kind: 'context',
      text,
    }))
    return h.div
      .attr('data-zen-external-file', ext.path)
      .class(zenStyles.diffBody)
      .children(...lines.map((line, index) => codeRow(ext.path, line, index)))
  }

  const codeView = () => {
    if (externalFile !== null) return externalCodeView(externalFile)
    if (active === undefined) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No changes to show.'))
    }
    if (active.lines.length === 0) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No lines in this file.'))
    }
    return h.div
      .class(zenStyles.section)
      .children(
        h.div.class(zenStyles.diffBody).children(...active.lines.map((line, index) => codeRow(active.path, line, index))),
        h.p.class(zenStyles.inlineHint).children('Touch a name for its definition and references'),
      )
  }

  const filterBox = (id: string, placeholder: string) =>
    options.onQueryChange === undefined
      ? null
      : h.div.class(zenStyles.searchWrap).children(
          h.span.attr('aria-hidden', 'true').class(`${iconMasks.search} ${zenStyles.searchIcon}`),
          h.input
            .attr('id', id)
            .attr('type', 'search')
            .attr('aria-label', placeholder)
            .attr('placeholder', placeholder)
            .class(zenStyles.searchInput)
            .value(query)
            .on('input', ({ value }) => options.onQueryChange?.(value)),
        )

  const filesView = () => {
    if (files.length === 0) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No files in these changes.'))
    }
    const filteredFiles = queryLower === '' ? files : files.filter(file => file.path.toLowerCase().includes(queryLower))
    const fileRow = (file: ParsedDiffFile) => {
      const fileViewed = viewed.includes(file.path)
      return h.button
        .key(file.path)
        .attr('type', 'button')
        .attr('data-zen-file-row', file.path)
        .attr('aria-current', active !== undefined && active.path === file.path ? 'true' : 'false')
        .class(zenStyles.row)
        .on('click', () => options.onSelectFile(file.path))
        .children(
          h.span
            .class(zenStyles.rowBody)
            .children(
              h.span.class(zenStyles.rowTitle).children(file.path),
              h.span.class(zenStyles.rowMeta).children(`+${String(file.additions)} -${String(file.deletions)}`),
            ),
          h.span.class(zenStyles.badge).children(fileViewed ? 'Viewed' : 'Not viewed'),
        )
    }
    return h.div
      .class(zenStyles.section)
      .children(
        h.span.class(zenStyles.detailMeta).children(`${String(files.length)} files · ${String(viewedCount)} of ${String(files.length)} viewed`),
        filterBox('zen-reader-files-filter', 'Filter files'),
        filteredFiles.length === 0
          ? h.p.class(zenStyles.diffNote).children('No files match this filter.')
          : h.div.class(zenStyles.sectionList).children(...filteredFiles.map(fileRow)),
      )
  }

  const outlineView = () => {
    if (active === undefined) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No changes to show.'))
    }
    if (outline.length === 0) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No symbols found in this file.'))
    }
    const filteredOutline =
      queryLower === '' ? outline : outline.filter(sym => sym.name.toLowerCase().includes(queryLower) || sym.kind.toLowerCase().includes(queryLower))
    const symbolRow = (symbol: OutlineSymbol) =>
      h.button
        .key(`${symbol.kind}:${symbol.name}:${String(symbol.line)}`)
        .attr('type', 'button')
        .attr('data-zen-outline-symbol', symbol.name)
        .attr('data-zen-outline-line', String(symbol.line))
        .class(zenStyles.row)
        .on('click', () => {
          const ref = { file: active.path, line: symbol.line, quote: symbol.name }
          if (options.onJumpToLine !== undefined) return options.onJumpToLine(ref)
          return options.onModeChange('code')
        })
        .children(
          h.span
            .class(zenStyles.rowBody)
            .children(h.span.class(zenStyles.rowTitle).children(symbol.name), h.span.class(zenStyles.rowMeta).children(symbol.kind)),
          h.span.class(zenStyles.rowTime).children(`line ${String(symbol.line)}`),
        )
    return h.div
      .class(zenStyles.section)
      .children(
        filterBox('zen-reader-outline-filter', 'Find symbols'),
        filteredOutline.length === 0
          ? h.p.class(zenStyles.diffNote).children('No symbols match this filter.')
          : h.div.class(zenStyles.sectionList).children(...filteredOutline.map(symbolRow)),
      )
  }

  const reviewView = () => {
    const paths = new Set(files.map(file => file.path))
    const pending = annotations.filter(
      annotation => annotation.sent !== true && (annotation.file === null || annotation.file === '' || paths.has(annotation.file)),
    )
    const annotationCard = (annotation: CodeReaderAnnotation, index: number) => {
      const hasFile = annotation.file !== null && annotation.file !== ''
      const source = hasFile
        ? annotation.line === null
          ? annotation.file
          : `${annotation.file}:${String(annotation.line)}`
        : annotation.quote.trim() === ''
          ? 'Annotation'
          : annotation.quote.trim()
      return h.div
        .key(annotation.id ?? `annotation-${String(index)}`)
        .class(zenStyles.detailSection)
        .children(
          h.span.class(zenStyles.detailLabel).children(source),
          annotation.note.trim() !== '' && h.p.class(zenStyles.detailText).children(annotation.note),
          annotation.quote.trim() !== '' && hasFile && h.p.class(zenStyles.detailHint).children(annotation.quote),
        )
    }
    const decisionButton = (entry: { readonly decision: ReviewDecision; readonly label: string; readonly hint: string; readonly className: string }) =>
      h.button
        .key(entry.decision)
        .attr('type', 'button')
        .attr('data-zen-review-decision', entry.decision)
        .attr('data-tip', entry.hint)
        .class(entry.className)
        .on('click', () => options.onReviewDecision(entry.decision))
        .children(entry.label)
    return h.div
      .class(zenStyles.section)
      .children(
        h.span.class(zenStyles.detailMeta).children(`${String(viewedCount)} of ${String(files.length)} files viewed`),
        pending.length === 0
          ? h.p.class(zenStyles.diffNote).children('No annotations on these changes.')
          : h.div.class(zenStyles.sectionList).children(...pending.map(annotationCard)),
        h.div.class(zenStyles.approvalActions).children(...reviewDecisions.map(decisionButton)),
      )
  }

  const closeSymbol = () => (options.onDismissSymbol !== undefined ? options.onDismissSymbol() : options.onModeChange(mode))
  const trustFork = () => (options.onTrustFork !== undefined ? options.onTrustFork() : options.onModeChange(mode))
  const jumpTo = (path: string, line: number) => {
    const inPatch = files.some(file => file.path === path)
    if (options.onJumpToLocation !== undefined) return options.onJumpToLocation({ path, line, inPatch })
    return inPatch ? options.onSelectFile(path) : options.onModeChange(mode)
  }

  const symbolCard = (inspection: SymbolInspectionState) => {
    const cardHeader = h.div.class(zenStyles.detailHead).children(
      h.div
        .class(zenStyles.detailTitleWrap)
        .children(
          h.h2.class(zenStyles.diffTitle).children(inspection.name),
          h.span
            .class(zenStyles.detailMeta)
            .children(`${inspection.file}:${String(inspection.line)}${inspection.side === 'base' ? ' · read before change' : ''}`),
        ),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-symbol-close')
        .attr('aria-label', 'Close symbol')
        .class(zenStyles.iconButton)
        .on('click', () => closeSymbol())
        .children(glyph(iconMasks.close)),
    )

    if (inspection.untrustedFork) {
      return h.section
        .attr('id', 'zen-symbol-card')
        .attr('aria-label', 'Symbol')
        .class(zenStyles.detailSection)
        .children(
          cardHeader,
          h.p
            .class(zenStyles.detailText)
            .children(
              'This code comes from a fork — You can read it. Definitions and references start a language server on it, so they wait until you trust it.',
            ),
          h.div.class(zenStyles.approvalActions).children(
            h.button
              .attr('type', 'button')
              .attr('id', 'zen-trust-fork-btn')
              .class(zenStyles.actionPrimary)
              .on('click', () => trustFork())
              .children('Trust this head'),
          ),
        )
    }

    if (inspection.loading) {
      return h.section
        .attr('id', 'zen-symbol-card')
        .attr('aria-label', 'Symbol')
        .class(zenStyles.detailSection)
        .children(cardHeader, h.p.class(zenStyles.detailHint).children('Loading symbol…'))
    }

    const hoverText = inspection.hover?.trim() ?? ''
    const noteText = inspection.note?.trim() ?? ''
    const hintText = inspection.hint?.trim() ?? ''
    const statusLine = () => {
      if (hoverText !== '') return h.p.class(zenStyles.detailText).children(hoverText)
      if (noteText !== '') return h.p.class(zenStyles.detailHint).children(noteText)
      return h.p.class(zenStyles.detailHint).children('No language server answered for this symbol.')
    }

    const definition = inspection.definition
    const definitionRows = []
    if (definition !== null) {
      const target = `${definition.path}:${String(definition.line)}`
      definitionRows.push(
        h.div.class(zenStyles.approvalActions).children(
          h.button
            .attr('type', 'button')
            .attr('data-zen-symbol-definition', target)
            .class(zenStyles.actionSecondary)
            .on('click', () => jumpTo(definition.path, definition.line))
            .children('Go to definition'),
          h.span.class(zenStyles.detailMeta).children(target),
        ),
      )
    }

    const filteredRefs =
      queryLower === ''
        ? inspection.references
        : inspection.references.filter(ref => ref.path.toLowerCase().includes(queryLower) || ref.preview.toLowerCase().includes(queryLower))

    const referenceRows = filteredRefs.map((reference, index) =>
      h.button
        .key(`${reference.path}:${String(reference.line)}:${String(index)}`)
        .attr('type', 'button')
        .attr('data-zen-symbol-reference', `${reference.path}:${String(reference.line)}`)
        .class(zenStyles.row)
        .on('click', () => jumpTo(reference.path, reference.line))
        .children(
          h.span
            .class(zenStyles.rowBody)
            .children(
              h.span.class(zenStyles.rowTitle).children(`${reference.path}:${String(reference.line)}`),
              reference.preview !== '' && h.span.class(zenStyles.rowMeta).children(reference.preview),
            ),
        ),
    )

    return h.section
      .attr('id', 'zen-symbol-card')
      .attr('aria-label', 'Symbol')
      .class(zenStyles.detailSection)
      .children(
        cardHeader,
        statusLine(),
        ...(hintText === '' ? [] : [h.p.class(zenStyles.detailHint).children(hintText)]),
        ...definitionRows,
        h.div
          .class(zenStyles.sectionList)
          .children(
            h.span.class(zenStyles.detailLabel).children(`References (${String(inspection.references.length)})`),
            inspection.references.length > 0 && filterBox('zen-reader-refs-filter', 'Filter references'),
            ...referenceRows,
          ),
      )
  }

  const readerBody = () => {
    switch (mode) {
      case 'files':
        return filesView()
      case 'outline':
        return outlineView()
      case 'review':
        return reviewView()
      case 'code':
        return codeView()
    }
  }

  const prevFile = activeIndex > 0 ? files[activeIndex - 1] : undefined
  const nextFile = activeIndex >= 0 && activeIndex + 1 < files.length ? files[activeIndex + 1] : undefined
  const navFooter =
    files.length > 1 && externalFile === null
      ? h.div.class(readerStyles.navFooter).children(
          h.button
            .attr('type', 'button')
            .attr('id', 'zen-reader-prev-file')
            .disabled(prevFile === undefined)
            .class(zenStyles.ghostControl)
            .on('click', () => (prevFile === undefined ? options.onModeChange(mode) : options.onSelectFile(prevFile.path)))
            .children(glyph(iconMasks.arrowLeft), 'Previous'),
          h.button
            .attr('type', 'button')
            .attr('id', 'zen-reader-next-file')
            .disabled(nextFile === undefined)
            .class(zenStyles.ghostControl)
            .on('click', () => (nextFile === undefined ? options.onModeChange(mode) : options.onSelectFile(nextFile.path)))
            .children('Next'),
        )
      : null

  return h.section
    .attr('id', 'zen-diff-pane')
    .attr('aria-label', 'Changes')
    .class(classes(zenStyles.diffPane))
    .children(header, backBreadcrumb, modeStrip, readerBody(), navFooter, ...(symbolInspection === null ? [] : [symbolCard(symbolInspection)]))
}
