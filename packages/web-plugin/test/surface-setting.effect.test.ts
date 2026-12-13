// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { settingSourceKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'
import { SettingShape } from '../src/settings-form/shape.ts'

/**
 * The tool surface (`mcp.surface`, `webmcp.surface`): its `core` and `flatClients` lists name what the installation
 * already knows, `tools.list`' operations and the clients `tools.surface` knows, so the form offers them instead of a
 * bare Add… box (r85 forms round). This checks the declaration reaches the form's shape.
 */
const surface = Schema.Struct({
  mode: Schema.optionalKey(Schema.Literals(['auto', 'flat', 'progressive'])),
  core: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    [settingSourceKey]: { operation: 'tools.list', path: 'tools', id: 'operation', label: 'title' },
  }),
  flatClients: Schema.optionalKey(Schema.Array(Schema.String)).annotate({ [settingSourceKey]: { operation: 'tools.surface', path: 'flatClients' } }),
})

const json = Schema.decodeUnknownSync(Schema.Json)(
  JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(surface, { includeAnnotationKey: key => key === settingSourceKey }).schema)),
)

describe('Settings › the tool surface names what is known', () => {
  it('each list carries the source its schema declares', () => {
    const shape = SettingShape.of(json)
    assert.strictEqual(shape.kind, 'object')
    if (shape.kind !== 'object') return
    const core = shape.fields.find(field => field.name === 'core')
    const flat = shape.fields.find(field => field.name === 'flatClients')
    assert.strictEqual(core?.shape.kind, 'list')
    assert.deepStrictEqual(core?.shape.kind === 'list' ? core.shape.source : undefined, {
      operation: 'tools.list',
      path: 'tools',
      id: 'operation',
      label: 'title',
    })
    assert.deepStrictEqual(flat?.shape.kind === 'list' ? flat.shape.source : undefined, { operation: 'tools.surface', path: 'flatClients' })
  })
})
