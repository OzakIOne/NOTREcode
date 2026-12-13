import { describe, expect, it } from '@effect/vitest'
import { Schema } from 'effect'
import { SettingShape } from '../src/settings-form/shape.ts'

const { applyAt, of: shapeOf } = SettingShape

/** The JSON Schema `config.schema` sends for an Effect Schema (the registry uses `toJsonSchemaDocument(...).schema`). */
const jsonOf = (schema: Schema.Top): Schema.Json =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema).schema)))

describe('a nested $on switch', () => {
  const shape = shapeOf(
    jsonOf(
      Schema.Struct({
        name: Schema.String,
        options: Schema.Struct({
          mode: Schema.String,
          limit: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 100 }))),
        }),
      }),
    ),
  )

  it('switching on writes the inner default at the path', () => {
    expect(applyAt({ shape, root: { name: 'keep', options: { mode: 'safe', limit: null } }, path: ['options', 'limit', '$on'], value: true })).toEqual({
      name: 'keep',
      options: { mode: 'safe', limit: 2 },
    })
  })

  it('switching off keeps both siblings', () => {
    expect(applyAt({ shape, root: { name: 'keep', options: { mode: 'safe', limit: 5 } }, path: ['options', 'limit', '$on'], value: false })).toEqual({
      name: 'keep',
      options: { mode: 'safe', limit: null },
    })
  })

  it('a root switch still uses the configured default', () => {
    expect(
      applyAt({
        shape: shapeOf(jsonOf(Schema.NullOr(Schema.Struct({ a: Schema.Int })))),
        root: null,
        path: ['$on'],
        value: true,
        rootDefault: { a: 9 },
      }),
    ).toEqual({ a: 9 })
  })
})
