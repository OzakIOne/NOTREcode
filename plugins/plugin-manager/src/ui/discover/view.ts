import { css } from '@notrecode/design/css'
import type { CatalogPreset, DiscoverEntry, DiscoverFeature, MissingMetadata } from './catalog.ts'
import type { BuilderState } from './builder.ts'

/**
 * The catalog presentation as a DOM-free element tree: a card, a detail page, a preset diff and a guided-step list.
 * Whoever paints it (the in-app Discover view) turns every child string into text with textContent, so catalog prose is
 * never parsed as HTML — the trap this module exists to close. Nothing here imports the kernel or a privileged secret
 * path.
 *
 * The painter lives beside the app that owns a document: keeping it out of this package lets the docs site import the
 * builder model without pulling a DOM renderer into its bundle.
 */

/** One attribute of an element: a string, or already-known numbers and booleans. Never raw markup. */
type ViewAttributes = Readonly<Record<string, string | number | boolean | undefined>>

export interface ViewElement {
  readonly tag: string
  readonly className?: string
  readonly attributes?: ViewAttributes
  readonly children?: ReadonlyArray<ViewChild>
}

/** A tree node is an element or a literal string; a string is always rendered as text, never as markup. */
export type ViewChild = ViewElement | string

/** Build one element. There is no markup entry point on purpose: children hold elements and strings only. */
interface ElementParts {
  readonly tag: string
  className?: string
  attributes?: ViewAttributes
  children?: ReadonlyArray<ViewChild>
}

const el = (
  tag: string,
  options: { readonly className?: string; readonly attributes?: ViewAttributes; readonly children?: ReadonlyArray<ViewChild> } = {},
  children?: ReadonlyArray<ViewChild>,
): ViewElement => {
  const element: ElementParts = { tag }
  if (options.className !== undefined) element.className = options.className
  if (options.attributes !== undefined) element.attributes = options.attributes
  const nodes = children ?? options.children
  if (nodes !== undefined) element.children = nodes
  return element
}

const styles = {
  card: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    paddingBlock: 2,
    paddingInline: 2,
    backgroundColor: 'bg-raised',
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }),
  title: css.class({ fontSize: 'md', fontWeight: 'medium', color: 'fg', margin: 0 }),
  link: css.class({ color: 'accent', textDecorationLine: 'underline', minHeight: '44px', display: 'inline-flex', alignItems: 'center' }),
  meta: css.class({ color: 'fg-muted', fontSize: 'xs', margin: 0 }),
  note: css.class({ color: 'fg-muted', fontSize: 'sm', margin: 0 }),
  plain: css.class({ margin: 0, fontSize: 'sm', color: 'fg' }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  sectionTitle: css.class({ fontSize: 'sm', fontWeight: 'semibold', margin: 0, color: 'fg' }),
  badge: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    height: '22px',
    paddingInline: 1,
    borderRadius: 'sm',
    fontSize: '2xs',
    fontWeight: 'medium',
  }),
  badgeOn: css.class({ backgroundColor: 'accent-subtle', color: 'accent-ink' }),
  badgeOff: css.class({ backgroundColor: 'bg-muted', color: 'fg-muted' }),
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0, paddingInlineStart: '1.5rem', fontSize: 'sm', color: 'fg' }),
  steps: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, margin: 0, padding: 0, listStyle: 'none' }),
  step: css.class({ display: 'flex', gap: 1.5, alignItems: 'flex-start', paddingBlock: 0.5 }),
  stepMark: css.class({ fontVariantNumeric: 'tabular-nums', color: 'fg-muted', fontSize: 'sm', minWidth: '1.5rem' }),
  stepCurrent: css.class({ fontWeight: 'medium', color: 'fg', margin: 0, fontSize: 'sm' }),
  stepTitle: css.class({ margin: 0, fontSize: 'sm', color: 'fg-muted' }),
  thumbs: css.class({ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'flex-start' }),
  thumb: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, maxWidth: '100%', margin: 0 }),
  shot: css.class({
    display: 'block',
    maxWidth: '100%',
    height: 'auto',
    borderRadius: 'sm',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
  }),
  table: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    justifyContent: 'space-between',
    gap: 1.5,
    fontSize: 'sm',
    paddingBlock: 0.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  notice: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, borderRadius: 'lg', paddingBlock: 1.5, paddingInline: 2, fontSize: 'sm' }),
  noticeError: css.class({ backgroundColor: 'danger-subtle', color: 'danger-ink' }),
  noticeInfo: css.class({ backgroundColor: 'bg-muted', color: 'fg' }),
}

/** What each missing field means to a reader; a value this map does not know still renders, never disappears. */
const missingLabels = {
  'catalog-page': 'no catalog page yet',
  'features-json': 'no feature declaration yet',
  description: 'no description yet',
  version: 'no version recorded',
  operations: 'no operation recorded',
  settings: 'no setting recorded',
  features: 'no feature listed',
  evidence: 'no screenshot or recording yet',
} satisfies Readonly<Record<MissingMetadata, string>>

const label = (missing: MissingMetadata) => missingLabels[missing]

/** "on by default" / "off by default": the default a visitor starts from, said once. */
const defaultLabel = (entry: DiscoverEntry) => (entry.enabledByDefault ? 'on by default' : 'off by default')

const badge = (text: string, className: string) => el('span', { className, attributes: { 'data-badge': text }, children: [text] })

/** A one-line title, falling back to the pitch and then the id: a card never renders an empty heading. */
const titleOf = (entry: DiscoverEntry) => entry.description ?? entry.pitch ?? entry.id

const proofLine = (proof: DiscoverFeature['proof'][number]): string => {
  if (proof.kind === 'debt') return 'debt: ' + (proof.debt ?? 'unrecorded')
  if (proof.kind === 'cli') return 'recording: ' + (proof.recording ?? 'unrecorded')
  if (proof.kind === 'periodic') return 'periodic check: ' + (proof.file ?? 'unrecorded')
  return proof.kind + ': ' + (proof.file ?? 'unrecorded') + (proof.test === null ? '' : ' — ' + proof.test)
}

/**
 * The evidence a card and a detail share: one image per screenshot pair, the phone capture beside the desktop one and
 * labelled when that half is missing, and one line per recording. Nothing is invented: no evidence is said out loud.
 */
const evidence = (entry: DiscoverEntry, options: EvidenceOptions = {}): ViewElement => {
  const base = options.mediaBase
  const thumbs =
    base === undefined
      ? []
      : entry.screenshots.map(pair =>
          el('figure', { className: styles.thumb }, [
            el('img', {
              className: styles.shot,
              attributes: { src: base + pair.desktop, alt: 'screenshot: ' + pair.desktop, loading: 'lazy', decoding: 'async' },
            }),
            pair.phone === null
              ? el('figcaption', { className: styles.meta, children: ['phone capture missing'] })
              : el('img', {
                  className: styles.shot,
                  attributes: { src: base + pair.phone, alt: 'phone screenshot: ' + pair.phone, loading: 'lazy', decoding: 'async' },
                }),
          ]),
        )
  const recordings = entry.recordings.map(recording =>
    el('p', {
      className: styles.note,
      children: ['recording: ' + recording.file + (recording.ansi ? ' (terminal colours shown as text)' : '')],
    }),
  )
  const empty = thumbs.length === 0 && recordings.length === 0
  // A build without the images beside it names them: a broken image is worse than a path a reader can find.
  const named =
    base !== undefined || entry.screenshots.length === 0
      ? []
      : [
          el('p', {
            className: styles.note,
            attributes: { 'data-evidence': 'not-carried' },
            children: [
              'screenshots (not carried by this build): ' +
                entry.screenshots.map(pair => pair.desktop + (pair.phone === null ? '' : ' + ' + pair.phone)).join('; '),
            ],
          }),
        ]
  return el('section', { className: styles.section, attributes: { 'aria-label': 'evidence for ' + entry.id } }, [
    el('h4', { className: styles.sectionTitle, children: ['Evidence'] }),
    ...(empty && named.length === 0
      ? [el('p', { className: styles.note, attributes: { 'data-missing': 'evidence' }, children: [label('evidence')] })]
      : [el('div', { className: styles.thumbs, children: thumbs }), ...recordings, ...named]),
  ])
}

/** What a feature needs before it works, from the plugin's own declaration: nothing is inferred from a directory. */
const requirements = (feature: DiscoverFeature | undefined, entry: DiscoverEntry): ViewElement => {
  const lines =
    feature === undefined
      ? entry.permissions.map(permission => 'permission: ' + permission)
      : [
          ...feature.requirements.permissions.map(permission => 'permission: ' + permission),
          ...feature.requirements.programs.map(program => 'program: ' + program),
          ...feature.requirements.accounts.map(account => 'account: ' + account),
          ...feature.requirements.keys.map(key => 'key: ' + key),
        ]
  return el('section', { className: styles.section, attributes: { 'aria-label': 'requirements for ' + entry.id } }, [
    el('h4', { className: styles.sectionTitle, children: ['Requirements'] }),
    lines.length === 0
      ? el('p', { className: styles.note, children: ['nothing beyond notrecode itself'] })
      : el('ul', { className: styles.list, children: lines.map(line => el('li', { children: [line] })) }),
  ])
}

/** Where a build serves the catalog's screenshots from, when it serves them at all. */
interface EvidenceOptions {
  /** The URL prefix the screenshots sit under (a slash beside the page, /catalog-media/ on the docs site). */
  readonly mediaBase?: string
}

/** One plugin as the plugin list shows it: what it is, whether it is on, and what it still lacks. */
const catalogCard = (entry: DiscoverEntry, options: { readonly href: string }): ViewElement =>
  el('article', { className: styles.card, attributes: { 'data-plugin': entry.id } }, [
    el('div', { className: styles.head }, [
      el('h3', { className: styles.title }, [el('a', { className: styles.link, attributes: { href: options.href }, children: [titleOf(entry)] })]),
      badge(defaultLabel(entry), entry.enabledByDefault ? styles.badgeOn : styles.badgeOff),
    ]),
    el('p', { className: styles.note, children: [entry.pitch ?? entry.description ?? label('description')] }),
    el('p', {
      className: styles.meta,
      children: ['id: ' + entry.id + (entry.version === null ? ' · ' + label('version') : ' · v' + entry.version)],
    }),
    ...(entry.missing.length === 0
      ? []
      : [
          el('p', {
            className: styles.meta,
            attributes: { 'data-missing': entry.missing.join(' ') },
            children: [entry.missing.map(label).join(' · ')],
          }),
        ]),
  ])

/** The one-plugin page: prose, use cases, key settings, features with their proof, then the raw evidence. */
const catalogDetail = (entry: DiscoverEntry, options: { readonly backHref: string } & EvidenceOptions): ViewElement =>
  el('article', { className: styles.card, attributes: { 'data-plugin': entry.id, 'data-view': 'detail' } }, [
    el('div', { className: styles.head }, [
      el('h2', { className: styles.title, children: [titleOf(entry)] }),
      badge(defaultLabel(entry), entry.enabledByDefault ? styles.badgeOn : styles.badgeOff),
    ]),
    el('p', { className: styles.note, children: [entry.pitch ?? entry.description ?? label('description')] }),
    el('a', { className: styles.link, attributes: { href: options.backHref }, children: ['back to the plugins'] }),
    ...(entry.useCases.length === 0
      ? []
      : [
          el('section', { className: styles.section, attributes: { 'aria-label': 'use cases for ' + entry.id } }, [
            el('h4', { className: styles.sectionTitle, children: ['Use cases'] }),
            el('ol', { className: styles.list, children: entry.useCases.map(text => el('li', { children: [text] })) }),
          ]),
        ]),
    ...(entry.keySettings.length === 0
      ? []
      : [
          el('section', { className: styles.section, attributes: { 'aria-label': 'key settings of ' + entry.id } }, [
            el('h4', { className: styles.sectionTitle, children: ['Key settings'] }),
            el('ul', {
              className: styles.list,
              children: entry.keySettings.map(setting => el('li', { children: [setting.key + ': ' + setting.text] })),
            }),
          ]),
        ]),
    ...(entry.features.length === 0
      ? [
          el('p', { className: styles.note, attributes: { 'data-missing': 'features' }, children: [label('features')] }),
          // No feature declares what this plugin needs, so the plugin's own permission list is all the page can say.
          requirements(undefined, entry),
        ]
      : entry.features.map(feature =>
          el('section', { className: styles.section, attributes: { 'data-feature': feature.id } }, [
            el('h4', { className: styles.sectionTitle, children: [feature.title] }),
            el('p', { className: styles.note, children: [feature.summary] }),
            el('p', { className: styles.meta, children: ['channels: ' + (feature.surfaces.join(', ') || 'none declared')] }),
            ...(feature.proof.length === 0
              ? [el('p', { className: styles.note, attributes: { 'data-missing': 'evidence' }, children: [label('evidence')] })]
              : [el('ul', { className: styles.list, children: feature.proof.map(proof => el('li', { children: [proofLine(proof)] })) })]),
            requirements(feature, entry),
          ]),
        )),
    evidence(entry, options),
  ])

/**
 * What a preset changes against what the reader has now: one row per plugin it names, with the current switch and the
 * preset's, and a line saying what it leaves alone.
 */
const presetDiff = (options: {
  readonly preset: CatalogPreset
  readonly state: BuilderState
  readonly plugins: ReadonlyArray<{ readonly id: string; readonly enabledByDefault: boolean }>
}): ViewElement => {
  const current = new Map(options.plugins.map(plugin => [plugin.id, options.state.switches.get(plugin.id) ?? plugin.enabledByDefault]))
  const rows = [...options.preset.enables.map(id => ({ id, target: true })), ...options.preset.disables.map(id => ({ id, target: false }))]
  return el('section', { className: styles.section, attributes: { 'aria-label': 'what ' + options.preset.name + ' changes' } }, [
    el('h4', { className: styles.sectionTitle, children: [options.preset.name] }),
    el('p', { className: styles.note, children: [options.preset.description] }),
    rows.length === 0
      ? el('p', { className: styles.note, children: ['this preset changes nothing'] })
      : el('ul', {
          className: styles.table,
          children: rows.map(row => {
            const now = current.get(row.id) ?? false
            return el('li', { className: styles.row, attributes: { 'data-plugin': row.id } }, [
              el('span', { children: [row.id] }),
              el('span', {
                children: [(now ? 'on' : 'off') + ' to ' + (row.target ? 'on' : 'off') + (now === row.target ? ' (already)' : '')],
              }),
            ])
          }),
        }),
    el('p', { className: styles.note, children: [options.preset.name + ' leaves every other plugin as it is.'] }),
  ])
}

/** Where the reader is in the setup flow: done, current, or still ahead. */
export interface GuidedStep {
  readonly id: string
  readonly title: string
  readonly detail: string
  readonly state: 'done' | 'current' | 'todo'
}

/** The attributes of one step: the current one also says so to a screen reader. */
const stepAttributes = (step: GuidedStep) => {
  const marks = { 'data-step': step.id, 'data-state': step.state }
  return step.state === 'current' ? { ...marks, 'aria-current': 'step' } : marks
}

/** The setup flow as an ordered list, with the current step marked for a screen reader too. */
const guidedSteps = (steps: ReadonlyArray<GuidedStep>): ViewElement =>
  el(
    'ol',
    { className: styles.steps, attributes: { 'aria-label': 'setup steps' } },
    steps.map((step, index) =>
      el('li', { className: styles.step, attributes: stepAttributes(step) }, [
        el('span', { className: styles.stepMark, children: [step.state === 'done' ? 'done' : String(index + 1)] }),
        el('div', { className: styles.section }, [
          el('p', { className: step.state === 'current' ? styles.stepCurrent : styles.stepTitle, children: [step.title] }),
          el('p', { className: styles.note, children: [step.detail] }),
        ]),
      ]),
    ),
  )

/** A message with its next step: every refusal and every failure says what to do, never only what went wrong. */
const notice = (options: { readonly tone: 'info' | 'error'; readonly message: string; readonly hint?: string }): ViewElement =>
  el(
    'div',
    {
      className: styles.notice + ' ' + (options.tone === 'error' ? styles.noticeError : styles.noticeInfo),
      attributes: { role: options.tone === 'error' ? 'alert' : 'status', 'data-tone': options.tone },
    },
    [
      el('p', { className: styles.plain, children: [options.message] }),
      ...(options.hint === undefined ? [] : [el('p', { className: styles.plain, children: [options.hint] })]),
    ],
  )

/** The whole catalog as a list of cards, in the catalog's own order. */
const catalogList = (entries: ReadonlyArray<DiscoverEntry>, options: { readonly hrefFor: (id: string) => string }): ViewElement =>
  el(
    'div',
    { className: styles.section, attributes: { 'aria-label': 'built-in plugins' } },
    entries.map(entry => catalogCard(entry, { href: options.hrefFor(entry.id) })),
  )

/**
 * The shared catalog presentation, as one namespace: cards, a detail page, a preset diff, guided steps and the notice
 * component. Each part is a function of data and a state; nothing here fetches, and nothing renders markup.
 */
export class CatalogView {
  static readonly el = el
  static readonly evidence = evidence
  static readonly requirements = requirements
  static readonly card = catalogCard
  static readonly detail = catalogDetail
  static readonly presetDiff = presetDiff
  static readonly guidedSteps = guidedSteps
  static readonly notice = notice
  static readonly list = catalogList
}
