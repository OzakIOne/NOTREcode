import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import {
  CatalogProjection,
  CatalogProjection as CatalogProjectionSchema,
  type FeatureInput,
  MediaReferences,
  Projection,
  type ProjectionInput,
  ProjectionProblems,
  UnsafePath,
} from '../src/catalog-projection.ts'
import { Catalog, type CatalogData, CatalogInvalid, type CatalogEntry } from '../src/catalog.ts'

/**
 * The pure projection cases: they read the registry's types and write no tree, so the file runs in a landing's selected
 * gate. The two cases that spawn the real generator live in `catalog-projection-generator.test.ts` (2026-12-08): two
 * `node docs/src/main.ts manifests` runs are 167 recorded seconds, over the gate's 90 s per-file cap, so split out they
 * leave main-check to run them after every push while this file stays under the cap.
 */
const setting = (key: string) => ({
  key,
  path: ['plugins', 'builtin', 'backlog', 'config', key.slice('backlog.'.length)],
  description: `${key} does it.`,
  scopes: ['installation'],
  apply: 'live',
  secret: false,
  default: null,
  env: null,
  control: { _tag: 'Json' as const },
})

const catalog: CatalogData = {
  plugins: [
    {
      id: 'backlog',
      description: 'Board.',
      version: '0.1.0',
      enabledByDefault: false,
      permissions: ['net', 'fs'],
      operations: [{ id: 'backlog.list', kind: 'query', description: 'Items.', destructive: false, readOnly: true, commands: ['notre backlog list'] }],
      settings: [setting('backlog.enabled'), setting('backlog.reviewMode')],
    },
    {
      id: 'goals',
      description: 'Goals.',
      version: null,
      enabledByDefault: true,
      permissions: [],
      operations: [],
      settings: [],
    },
  ],
  presets: [],
}

const page = (id: string, text: string) => {
  const entry = Catalog.parseEntry({ id, text })
  return entry instanceof CatalogInvalid ? entry : entry
}

const pages: ReadonlyArray<CatalogEntry> = [
  page(
    'backlog',
    '---\nreadme: plugins/backlog/README.md\nscreenshots: shots/backlog-phone-01-board.png, shots/backlog-desktop-01-board.png\nrecordings: apps/cli/artifacts/backlog-list.txt\n---\n\nA kanban board.\n\n## Use cases\n\n1. **Claim it**: an agent claims an item.\n2. **Sync**: issues mirror both ways.\n\n## Key settings\n\n1. `backlog.reviewMode`: gated.\n',
  ),
  page('goals', '---\nreadme: plugins/goals/README.md\n---\n\nLong-running goals.\n\n## Use cases\n\n1. **Overnight**: it runs.\n'),
].flatMap(entry => (entry instanceof CatalogInvalid ? [] : [entry]))

const features = (id: string, list: ReadonlyArray<FeatureInput>) => new Map([[id, list]])

const board: FeatureInput = {
  id: 'board',
  title: 'The board',
  summary: 'A kanban board.',
  surfaces: ['web', 'cli'],
  operations: ['backlog.list'],
  settings: ['backlog.reviewMode'],
  proof: [
    { kind: 'scene', file: 'apps/web/test/backlog.scene.test.ts', test: 'shows the columns' },
    { kind: 'cli', recording: 'apps/cli/artifacts/backlog-list.txt' },
    { kind: 'screenshot', desktop: 'apps/web/artifacts/backlog-desktop-01-board.png', phone: 'apps/web/artifacts/backlog-phone-01-board.png' },
  ],
}

const files = new Map<string, number>([
  ['plugins/backlog/README.md', 10],
  ['plugins/goals/README.md', 11],
  ['shots/backlog-phone-01-board.png', 20],
  ['shots/backlog-desktop-01-board.png', 21],
  ['apps/cli/artifacts/backlog-list.txt', 30],
  ['apps/web/artifacts/backlog-desktop-01-board.png', 40],
  ['apps/web/artifacts/backlog-phone-01-board.png', 41],
  ['apps/web/test/backlog.scene.test.ts', 50],
])

const input = (overrides: Partial<ProjectionInput> = {}): ProjectionInput => ({
  catalog,
  entries: pages,
  registry: new Set(['backlog', 'goals']),
  features: features('backlog', [board]),
  exists: file => files.has(file),
  size: file => files.get(file) ?? 0,
  ...overrides,
})

describe('catalog projection', () => {
  it.effect('refuses a path that escapes the repository or names something else', () =>
    Effect.sync(() => {
      assert.isUndefined(UnsafePath.problem('apps/web/artifacts/a.png'))
      for (const unsafe of [
        '../secrets.png',
        'apps/../../etc/passwd',
        '/etc/passwd',
        'https://example.com/a.png',
        'apps\\web\\a.png',
        'apps//a.png',
        'a\u0000b',
        '~/a.png',
      ])
        assert.isString(UnsafePath.problem(unsafe), `${unsafe} must be refused`)
    }),
  )

  it('merges the registry, the page prose and the optional feature declarations into one entry per built-in', () => {
    const projection = Projection.of(input())
    assert.strictEqual(projection.version, 1)
    assert.deepStrictEqual(
      projection.entries.map(entry => entry.id),
      ['backlog', 'goals'],
    )
    const backlog = projection.entries[0]
    if (backlog === undefined) return assert.fail('backlog entry')
    assert.strictEqual(backlog.pitch, 'A kanban board.')
    assert.deepStrictEqual(backlog.useCases, ['**Claim it**: an agent claims an item.', '**Sync**: issues mirror both ways.'])
    assert.deepStrictEqual(backlog.keySettings, [{ key: 'backlog.reviewMode', text: 'gated.' }])
    assert.strictEqual(backlog.featuresSource, 'declared')
    assert.deepStrictEqual(
      backlog.features.map(feature => feature.id),
      ['board'],
    )
    assert.deepStrictEqual(backlog.missing, [])
    const goals = projection.entries[1]
    if (goals === undefined) return assert.fail('goals entry')
    assert.strictEqual(goals.featuresSource, 'page-only')
    assert.deepStrictEqual(goals.missing, ['features-json', 'features', 'version', 'operations', 'settings', 'evidence'])
  })

  it('pairs a screenshot with its phone sibling across both sources, and keeps a phone capture alone rather than dropping it', () => {
    const projection = Projection.of(input())
    const backlog = projection.entries[0]
    if (backlog === undefined) return assert.fail('backlog entry')
    assert.deepStrictEqual(backlog.screenshots, [
      { desktop: 'apps/web/artifacts/backlog-desktop-01-board.png', phone: 'apps/web/artifacts/backlog-phone-01-board.png', namedBy: ['features-json'] },
      { desktop: 'shots/backlog-desktop-01-board.png', phone: 'shots/backlog-phone-01-board.png', namedBy: ['catalog-page'] },
    ])
    assert.deepStrictEqual(backlog.recordings, [{ file: 'apps/cli/artifacts/backlog-list.txt', ansi: false, json: false }])
    const orphan = Catalog.parseEntry({
      id: 'backlog',
      text: '---\nreadme: plugins/backlog/README.md\nscreenshots: shots/backlog-phone-02-only.png\n---\n\nBoard.\n\n## Use cases\n',
    })
    if (orphan instanceof CatalogInvalid) return assert.fail(orphan.message)
    const projected = Projection.of(input({ entries: [orphan], features: new Map() }))
    assert.deepStrictEqual(projected.entries[0]?.screenshots, [{ desktop: 'shots/backlog-phone-02-only.png', phone: null, namedBy: ['catalog-page'] }])
  })

  it('a feature with no proof beyond a debt entry is marked as missing evidence, and keeps the debt reference', () => {
    const debt: FeatureInput = { ...board, id: 'unproven', proof: [{ kind: 'debt', id: 'backlog-unproven' }] }
    const projection = Projection.of(input({ features: features('backlog', [debt]) }))
    const feature = projection.entries[0]?.features[0]
    if (feature === undefined) return assert.fail('feature')
    assert.deepStrictEqual(feature.missing, ['evidence'])
    assert.deepStrictEqual(feature.proof, [{ kind: 'debt', file: null, test: null, debt: 'backlog-unproven', recording: null }])
    assert.deepStrictEqual(feature.requirements.permissions, ['fs', 'net'])
  })

  it('is deterministic: the same input writes the same bytes, whatever order the sources are in', () => {
    const first = Projection.of(input())
    const reordered = Projection.of({
      ...input(),
      catalog: { ...catalog, plugins: [...catalog.plugins].reverse() },
      features: new Map([...features('backlog', [board])].reverse()),
    })
    assert.strictEqual(JSON.stringify(reordered, null, 2), JSON.stringify(first, null, 2))
    assert.match(`${JSON.stringify(first, null, 2)}\n`, /"version": 1/u)
  })

  it('refuses an unknown id, a missing file, an unsafe path and a feature citing something its plugin does not have', () => {
    const ghost = page('ghost', '---\nreadme: plugins/goals/README.md\n---\n\nGhost.\n\n## Use cases\n')
    if (ghost instanceof CatalogInvalid) return assert.fail(ghost.message)
    const stray = { ...board, id: 'stray', operations: ['backlog.nope'], settings: ['backlog.nope'] }
    const problems = ProjectionProblems.all(
      input({
        entries: [...pages, ghost],
        features: new Map([
          ['backlog', [stray, { ...board, id: 'stray' }]],
          ['unknown', [board]],
        ]),
      }),
    )
    assert.deepStrictEqual(
      problems.map(finding => `${finding.kind}: ${finding.message}`),
      [
        'broken: docs/catalog/ghost.md describes no built-in: rename it to a built-in id or delete it',
        'citation: plugins/backlog/features.json: feature stray names backlog.nope, which backlog does not expose itself',
        'citation: plugins/backlog/features.json: feature stray names backlog.nope, which is not a backlog setting',
        'broken: plugins/backlog/features.json: feature stray is declared twice: feature ids are unique per plugin',
      ],
    )
    const unsafe = ProjectionProblems.all(input({ features: features('backlog', [{ ...board, proof: [{ kind: 'unit', file: '../x.ts', test: 't' }] }]) }))
    assert.deepStrictEqual(
      unsafe.map(finding => `${finding.kind}: ${finding.message}`),
      ['broken: plugins/backlog/features.json: feature board: ../x.ts contains an empty, "." or ".." segment'],
    )
    const absent = ProjectionProblems.all(input({ exists: file => file !== 'apps/cli/artifacts/backlog-list.txt' }))
    assert.deepStrictEqual(
      absent.map(finding => `${finding.kind}: ${finding.message}`),
      [
        'broken: plugins/backlog/features.json: feature board names apps/cli/artifacts/backlog-list.txt, which does not exist',
        'broken: catalog-page and features-json names apps/cli/artifacts/backlog-list.txt, which does not exist',
      ],
    )
  })

  it.effect('the public shape decodes exactly: a consumer reads it without docs types, and extra keys are refused', () =>
    Effect.gen(function* () {
      const projection = Projection.of(input())
      const decoded = yield* Schema.decodeUnknownEffect(CatalogProjectionSchema)(projection, { onExcessProperty: 'error' })
      assert.deepStrictEqual(decoded, projection)
      const withExcess = { ...projection, leaked: 'secret' }
      const failure = yield* Effect.flip(Schema.decodeUnknownEffect(CatalogProjectionSchema)(withExcess, { onExcessProperty: 'error' }))
      assert.match(String(failure), /leaked/u)
    }),
  )

  it('lists each media path once with the byte size the generator measured, and names who asked for it', () => {
    const projection: CatalogProjection = Projection.of(input())
    assert.deepStrictEqual(
      MediaReferences.all(input()).map(reference => reference.file),
      [
        'apps/cli/artifacts/backlog-list.txt',
        'apps/web/artifacts/backlog-desktop-01-board.png',
        'apps/web/artifacts/backlog-phone-01-board.png',
        'shots/backlog-desktop-01-board.png',
        'shots/backlog-phone-01-board.png',
      ],
    )
    assert.deepStrictEqual(projection.media[0], {
      path: 'apps/cli/artifacts/backlog-list.txt',
      kind: 'recording',
      bytes: 30,
      namedBy: ['catalog-page', 'features-json'],
    })
    const absent = Projection.of(input({ exists: file => file !== 'shots/backlog-phone-01-board.png' }))
    assert.isFalse(
      absent.media.some(media => media.path === 'shots/backlog-phone-01-board.png'),
      'an absent artifact is never copied',
    )
    assert.deepStrictEqual(
      ProjectionProblems.all(input({ exists: file => file !== 'shots/backlog-phone-01-board.png' })).map(finding => finding.message),
      ['catalog-page names shots/backlog-phone-01-board.png, which does not exist'],
    )
  })
})
