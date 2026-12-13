import { describe, expect, it } from '@effect/vitest'
import type { DiscoverEntry } from '../src/ui/discover/catalog.ts'
import { CatalogView, type ViewChild, type ViewElement } from '../src/ui/discover/view.ts'
import { catalog } from './fixtures/discover-catalog.ts'

const entry = (extra: Partial<DiscoverEntry> = {}): DiscoverEntry => ({
  id: 'goals',
  source: 'builtin',
  description: 'goals <b>and</b> their rounds',
  pitch: 'set a round budget',
  readme: null,
  version: '1.0.0',
  enabledByDefault: true,
  permissions: ['config.read'],
  operations: ['goals.set'],
  settings: ['goals.maxRounds'],
  keySettings: [{ key: 'goals.maxRounds', text: 'how many rounds one goal may run' }],
  useCases: ['bound a goal'],
  screenshots: [{ desktop: 'plugins/goals/artifacts/goals-desktop-01.png', phone: 'plugins/goals/artifacts/goals-phone-01.png', namedBy: ['catalog-page'] }],
  recordings: [],
  features: [],
  featuresSource: 'page-only',
  missing: [],
  ...extra,
})

/** Every string the tree carries, in document order: what a painter would set as text. */
const strings = (node: ViewChild): ReadonlyArray<string> => (typeof node === 'string' ? [node] : (node.children ?? []).flatMap(child => strings(child)))

/** Every element of the tree, the root included. */
const elements = (node: ViewChild): ReadonlyArray<ViewElement> => (typeof node === 'string' ? [] : [node, ...(node.children ?? []).flatMap(elements)])

describe('the catalog card', () => {
  it('renders catalog prose as text, never as markup', () => {
    const card = CatalogView.card(entry(), { href: '#/plugin/goals' })
    expect(strings(card)).toContain('goals <b>and</b> their rounds')
    expect(elements(card).every(element => element.tag !== 'b')).toBe(true)
  })

  it('carries only the fields a painter reads, so there is no HTML entry point', () => {
    const keys = new Set(elements(CatalogView.list([entry()], { hrefFor: id => '#/plugin/' + id })).flatMap(element => Object.keys(element)))
    expect([...keys].sort()).toEqual(['attributes', 'children', 'className', 'tag'])
  })

  it('links to the plugin and says whether it is on by default', () => {
    const card = CatalogView.card(entry({ enabledByDefault: false }), { href: '#/plugin/goals' })
    const links = elements(card).filter(element => element.tag === 'a')
    expect(links.map(link => link.attributes)).toEqual([{ href: '#/plugin/goals' }])
    expect(links[0]?.className).toBeDefined()
    expect(strings(card)).toContain('off by default')
  })

  it('labels what the catalog does not know yet instead of hiding it', () => {
    const card = CatalogView.card(entry({ description: null, pitch: null, version: null, missing: ['description', 'version', 'evidence'] }), {
      href: '#/plugin/goals',
    })
    expect(strings(card)).toContain('no description yet')
    expect(strings(card).some(line => line.includes('no version recorded'))).toBe(true)
    const missing = elements(card).find(element => element.attributes?.['data-missing'] !== undefined)
    expect(missing?.attributes?.['data-missing']).toBe('description version evidence')
  })
})

describe('the catalog detail', () => {
  it('lists use cases and key settings, then what a feature needs', () => {
    const detail = CatalogView.detail(entry(), { backHref: '#/plugins' })
    expect(strings(detail)).toContain('bound a goal')
    expect(strings(detail)).toContain('goals.maxRounds: how many rounds one goal may run')
    expect(strings(detail)).toContain('no feature listed')
    expect(strings(detail)).toContain('permission: config.read')
  })

  it('keeps a desktop screenshot whose phone half is missing, and labels the half pair', () => {
    const detail = CatalogView.detail(
      entry({ screenshots: [{ desktop: 'plugins/goals/artifacts/goals-desktop-01.png', phone: null, namedBy: ['features-json'] }] }),
      { backHref: '#/plugins', mediaBase: '/' },
    )
    const images = elements(detail).filter(element => element.tag === 'img')
    expect(images.map(image => image.attributes?.['src'])).toEqual(['/plugins/goals/artifacts/goals-desktop-01.png'])
    expect(strings(detail)).toContain('phone capture missing')
  })

  it('says so when there is no evidence at all', () => {
    expect(strings(CatalogView.evidence(entry({ screenshots: [], recordings: [] })))).toContain('no screenshot or recording yet')
  })

  it('names the screenshots a build does not carry instead of loading broken images', () => {
    const named = CatalogView.evidence(entry())
    expect(elements(named).some(element => element.tag === 'img')).toBe(false)
    expect(strings(named).some(line => line.includes('goals-desktop-01.png'))).toBe(true)
  })
})

describe('the preset diff', () => {
  it('shows what changes and marks a plugin the preset leaves alone', () => {
    const preset = catalog().presets[0]!
    const diff = CatalogView.presetDiff({ preset, state: { switches: new Map([['goals', false]]), values: new Map() }, plugins: catalog().plugins })
    expect(strings(diff)).toContain('minimal')
    expect(strings(diff)).toContain('off to off (already)')
    expect(strings(diff)).toContain('minimal leaves every other plugin as it is.')
  })
})

describe('the guided steps', () => {
  it('marks exactly the current step for a screen reader', () => {
    const steps = CatalogView.guidedSteps([
      { id: 'welcome', title: 'Welcome', detail: 'what this page does', state: 'done' },
      { id: 'plugins', title: 'Plugins', detail: 'what is on', state: 'current' },
      { id: 'review', title: 'Review', detail: 'what changes', state: 'todo' },
    ])
    const items = elements(steps).filter(element => element.tag === 'li')
    expect(items.map(item => item.attributes?.['aria-current'] ?? null)).toEqual([null, 'step', null])
    expect(items.map(item => item.attributes?.['data-state'])).toEqual(['done', 'current', 'todo'])
    expect(strings(steps)).toContain('done')
  })
})

describe('a notice', () => {
  it('is an alert with a next step when it reports a failure', () => {
    const failed = CatalogView.notice({ tone: 'error', message: 'the key was not stored', hint: 'reload the page and paste it again' })
    expect(failed.attributes?.['role']).toBe('alert')
    expect(strings(failed)).toContain('reload the page and paste it again')
  })
})
