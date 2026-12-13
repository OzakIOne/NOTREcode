import type { CatalogData, CatalogPlugin, CatalogSetting } from '../../src/ui/discover/catalog.ts'

/** A setting the builder may edit: one of each control, and a secret it must leave alone. */
const setting = (key: string, control: CatalogSetting['control'], extra: Partial<CatalogSetting> = {}): CatalogSetting => ({
  key,
  path: ['plugins', 'builtin', 'goals', 'config', key.split('.')[1] ?? key],
  description: 'what ' + key + ' does',
  scopes: ['installation', 'project'],
  apply: 'restart',
  secret: false,
  default: null,
  env: null,
  control,
  ...extra,
})

const plugin = (id: string, extra: Partial<CatalogPlugin> = {}): CatalogPlugin => ({
  id,
  description: id + ' does a thing',
  version: '1.0.0',
  enabledByDefault: true,
  permissions: [],
  settings: [],
  ...extra,
})

/** The catalog both the builder and the views are tested against: two plugins, one preset, one secret setting. */
export const catalog = (): CatalogData => ({
  plugins: [
    plugin('goals', {
      settings: [
        setting('goals.maxRounds', { _tag: 'Number', integer: true, minimum: 1, maximum: 10 }, { default: 3 }),
        setting('goals.mode', { _tag: 'Choice', choices: ['fast', 'careful'] }, { default: 'fast' }),
        setting('goals.token', { _tag: 'Text' }, { secret: true }),
        setting('goals.rules', { _tag: 'Json' }),
      ],
    }),
    plugin('backlog', { enabledByDefault: false, version: null }),
  ],
  presets: [{ name: 'minimal', description: 'the smallest useful notrecode', enables: [], disables: ['goals'] }],
})
