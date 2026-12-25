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
  readonly loading: boolean
  readonly hover: string | null
  readonly note: string | null
  readonly hint: string | null
  readonly definition: { readonly path: string; readonly line: number } | null
  readonly references: ReadonlyArray<{ readonly path: string; readonly line: number; readonly preview: string }>
  readonly untrustedFork: boolean
}

export interface CodeReaderOptions<Msg> {
  readonly patch: string
  readonly mode?: CodeReaderMode
  readonly activeFile?: string
  readonly viewed?: ReadonlyArray<string>
  readonly annotations?: ReadonlyArray<CodeReaderAnnotation>
  readonly symbolInspection?: SymbolInspectionState | null
  readonly onModeChange: (mode: CodeReaderMode) => Msg
  readonly onSelectFile: (path: string) => Msg
  readonly onToggleViewed: (path: string) => Msg
  readonly onClose: () => Msg
  readonly onAnnotateLine: (input: CodeReaderLineRef) => Msg
  readonly onReviewDecision: (decision: ReviewDecision) => Msg
  readonly onJumpToLine?: (input: CodeReaderLineRef) => Msg
  readonly onInspectSymbol?: (input: { readonly file: string; readonly line: number; readonly col: number; readonly name: string }) => Msg
  readonly onDismissSymbol?: () => Msg
  readonly onTrustFork?: () => Msg
}

const readerStyles = {
  lineNumber: css.class({
    margin: 0,
    padding: 0,
    minWidth: '28px',
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'accent-ink',
    fontFamily: 'mono',
    cursor: 'pointer',
    textAlign: 'start',
  }),
  annotatedDot: css.class({
    display: 'inline-block',
    width: '6px',
    height: '6px',
    marginInline: 0.5,
    borderWidth: '1px',
    borderStyle: 'dotted',
    borderColor: 'accent',
    borderRadius: 'full',
  }),
  symbolButton: css.class({
    display: 'inline',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'inherit',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    cursor: 'pointer',
    textDecorationLine: 'underline',
    textDecorationStyle: 'dotted',
    _hover: { color: 'accent-ink' },
  }),
}

const readerModes: ReadonlyArray<{ readonly value: CodeReaderMode; readonly label: string }> = [
  { value: 'code', label: 'Code' },
  { value: 'files', label: 'Files' },
  { value: 'outline', label: 'Outline' },
  { value: 'review', label: 'Review' },
]

const reviewDecisions: ReadonlyArray<{ readonly decision: ReviewDecision; readonly label: string; readonly className: string }> = [
  { decision: 'request-changes', label: 'Request changes', className: zenStyles.actionSecondary },
  { decision: 'accept', label: 'Accept', className: zenStyles.actionPrimary },
  { decision: 'reject', label: 'Reject', className: zenStyles.actionDangerGhost },
]

const identifierPattern = /[A-Za-z_$][\w$]{2,}/u

export const renderCodeReader = <Msg>(h: Html.H<Msg>, options: CodeReaderOptions<Msg>) => {
  const files = parseUnifiedDiff(options.patch)
  const active = files.find(file => file.path === options.activeFile) ?? files[0]
  const mode = options.mode ?? 'code'
  const viewed = options.viewed ?? []
  const annotations = options.annotations ?? []
  const symbolInspection = options.symbolInspection ?? null
  const outline = active === undefined ? [] : extractOutline(active)
  const glyph = (mask: string) => h.span.attr('aria-hidden', 'true').class(mask)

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

  const modeStrip = h.div
    .class(zenStyles.segmented)
    .attr('role', 'group')
    .attr('aria-label', 'Reader mode')
    .children(...readerModes.map(modeButton))

  const filePath = active?.path ?? 'Changes'
  const additions = active?.additions ?? 0
  const deletions = active?.deletions ?? 0
  const isViewed = active !== undefined && viewed.includes(active.path)
  const summary = `+${String(additions)} -${String(deletions)}`

  const header = h.div.class(zenStyles.diffHead).children(
    h.div.class(zenStyles.detailTitleWrap).children(h.h2.class(zenStyles.diffTitle).children(filePath), h.span.class(zenStyles.detailMeta).children(summary)),
    active !== undefined &&
      h.label.class(zenStyles.inlineHint).children(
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

  const hasLineAnnotation = (path: string, line: number): boolean =>
    annotations.some(annotation => annotation.sent !== true && annotation.file === path && annotation.line === line)

  const lineNumberButton = (path: string, lineNumber: number, quote: string) =>
    h.button
      .attr('type', 'button')
      .attr('data-zen-diff-line', String(lineNumber))
      .attr('aria-label', `Annotate line ${String(lineNumber)}`)
      .class(classes(zenStyles.inlineHint, readerStyles.lineNumber))
      .on('click', () => options.onAnnotateLine({ file: path, line: lineNumber, quote }))

  const lineText = (path: string, line: ParsedDiffLine, lineNumber: number | null) => {
    const rawText = line.text === '' ? ' ' : line.text
    const onInspectSymbol = options.onInspectSymbol
    if (line.kind === 'hunk' || lineNumber === null || onInspectSymbol === undefined) return rawText
    const match = identifierPattern.exec(line.text)
    if (match === null) return rawText
    const name = match[0]
    const col = match.index + 1
    return h.span.children(
      line.text.slice(0, match.index),
      h.button
        .attr('type', 'button')
        .attr('data-zen-symbol', name)
        .attr('data-zen-symbol-file', path)
        .attr('data-zen-symbol-line', String(lineNumber))
        .attr('data-zen-symbol-col', String(col))
        .attr('aria-label', `Inspect symbol ${name}`)
        .class(readerStyles.symbolButton)
        .on('click', () => onInspectSymbol({ file: path, line: lineNumber, col, name }))
        .children(name),
      line.text.slice(match.index + name.length),
    )
  }

  const codeRow = (path: string, line: ParsedDiffLine, index: number) => {
    const lineNumber = line.newLine ?? line.oldLine
    const annotated = lineNumber !== null && hasLineAnnotation(path, lineNumber)
    return h.div
      .key(`${path}:${String(index)}`)
      .attr('data-kind', line.kind)
      .attr('data-zen-diff-row', lineNumber === null ? 'hunk' : String(lineNumber))
      .class(zenStyles.diffLine)
      .children(
        lineNumber === null ? h.span.attr('aria-hidden', 'true').class(zenStyles.inlineHint).children(' ') : lineNumberButton(path, lineNumber, line.text),
        annotated && h.span.attr('data-zen-annotated', '').attr('aria-hidden', 'true').class(readerStyles.annotatedDot),
        h.span.children(lineText(path, line, lineNumber)),
      )
  }

  const codeView = () => {
    if (active === undefined) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No changes to show.'))
    }
    if (active.lines.length === 0) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No lines in this file.'))
    }
    return h.div.class(zenStyles.diffBody).children(...active.lines.map((line, index) => codeRow(active.path, line, index)))
  }

  const filesView = () => {
    if (files.length === 0) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No files in these changes.'))
    }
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
    return h.div.class(zenStyles.sectionList).children(...files.map(fileRow))
  }

  const outlineView = () => {
    if (active === undefined) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No changes to show.'))
    }
    if (outline.length === 0) {
      return h.div.class(zenStyles.section).children(h.p.class(zenStyles.diffNote).children('No symbols found in this file.'))
    }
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
    return h.div.class(zenStyles.sectionList).children(...outline.map(symbolRow))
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
    const decisionButton = (entry: { readonly decision: ReviewDecision; readonly label: string; readonly className: string }) =>
      h.button
        .key(entry.decision)
        .attr('type', 'button')
        .attr('data-zen-review-decision', entry.decision)
        .class(entry.className)
        .on('click', () => options.onReviewDecision(entry.decision))
        .children(entry.label)
    return h.div
      .class(zenStyles.section)
      .children(
        pending.length === 0
          ? h.p.class(zenStyles.diffNote).children('No annotations on these changes.')
          : h.div.class(zenStyles.sectionList).children(...pending.map(annotationCard)),
        h.div.class(zenStyles.approvalActions).children(...reviewDecisions.map(decisionButton)),
      )
  }

  const closeSymbol = () => (options.onDismissSymbol !== undefined ? options.onDismissSymbol() : options.onModeChange(mode))
  const trustFork = () => (options.onTrustFork !== undefined ? options.onTrustFork() : options.onModeChange(mode))

  const symbolCard = (inspection: SymbolInspectionState) => {
    const header = h.div.class(zenStyles.detailHead).children(
      h.div
        .class(zenStyles.detailTitleWrap)
        .children(
          h.h2.class(zenStyles.diffTitle).children(inspection.name),
          h.span.class(zenStyles.detailMeta).children(`${inspection.file}:${String(inspection.line)}`),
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
          header,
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
        .children(header, h.p.class(zenStyles.detailHint).children('Loading symbol…'))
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
      const inPatch = files.some(file => file.path === definition.path)
      definitionRows.push(
        h.div.class(zenStyles.approvalActions).children(
          h.button
            .attr('type', 'button')
            .attr('data-zen-symbol-definition', target)
            .class(zenStyles.actionSecondary)
            .on('click', () => (inPatch ? options.onSelectFile(definition.path) : options.onModeChange(mode)))
            .children('Go to definition'),
          h.span.class(zenStyles.detailMeta).children(target),
        ),
      )
    }

    const referenceRows = inspection.references.map((reference, index) =>
      h.div
        .key(`${reference.path}:${String(reference.line)}:${String(index)}`)
        .attr('data-zen-symbol-reference', `${reference.path}:${String(reference.line)}`)
        .children(
          h.span.class(zenStyles.detailLabel).children(`${reference.path}:${String(reference.line)}`),
          h.p.class(zenStyles.detailHint).children(reference.preview),
        ),
    )

    return h.section
      .attr('id', 'zen-symbol-card')
      .attr('aria-label', 'Symbol')
      .class(zenStyles.detailSection)
      .children(
        header,
        statusLine(),
        ...(hintText === '' ? [] : [h.p.class(zenStyles.detailHint).children(hintText)]),
        ...definitionRows,
        h.div
          .class(zenStyles.sectionList)
          .children(h.span.class(zenStyles.detailLabel).children(`References (${String(inspection.references.length)})`), ...referenceRows),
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

  return h.section
    .attr('id', 'zen-diff-pane')
    .attr('aria-label', 'Changes')
    .class(classes(zenStyles.diffPane))
    .children(header, modeStrip, readerBody(), ...(symbolInspection === null ? [] : [symbolCard(symbolInspection)]))
}
