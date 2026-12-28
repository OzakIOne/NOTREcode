import { assert, describe, it } from '@effect/vitest'
import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { SettingShape } from '@notrecode/web-plugin/settings-form/shape'
import { Schema } from 'effect'
import { ThreadTitlesConfig, TitleRoutes } from '../src/config.ts'

describe('the Generated titles settings', () => {
  it('offers the three Automatic choices in plain words, defaulting to when a model is chosen, and shows the output default', () => {
    // The keys a setting form reads come with the document, as the settings registry sends it.
    const document = Schema.decodeUnknownSync(Schema.Json)(
      JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(ThreadTitlesConfig, { includeAnnotationKey: key => key === settingKindKey }).schema)),
    )
    const shape = SettingShape.of(document)
    assert.strictEqual(shape.kind, 'object')
    if (shape.kind !== 'object') return
    const automatic = shape.fields.find(field => field.name === 'automatic')
    assert.isDefined(automatic)
    assert.strictEqual(automatic?.default, 'model')
    assert.strictEqual(automatic?.shape.kind, 'enum')
    if (automatic?.shape.kind === 'enum')
      assert.deepStrictEqual(automatic.shape, {
        kind: 'enum',
        options: ['model', 'always', 'asked'],
        titles: { model: 'When a title model is chosen', always: 'Always', asked: 'Only when asked' },
      })
    const model = shape.fields.find(field => field.name === 'model')
    assert.isDefined(model)
    assert.strictEqual(
      model?.description,
      'Generate title sends up to 8,000 characters of the thread’s messages to the first model and account. If it can’t answer, the next model gets the same messages.',
    )
    // The old saved string is one of the shapes the field accepts, and the picker is still the control it declares.
    assert.strictEqual(model?.shape.kindWord, 'title-model', 'the form draws the title model picker for it')
    const maxOutputTokens = shape.fields.find(field => field.name === 'maxOutputTokens')
    assert.strictEqual(maxOutputTokens?.default, 200)
    assert.strictEqual(maxOutputTokens?.shape.kind, 'number')
    if (maxOutputTokens?.shape.kind === 'number') assert.strictEqual(maxOutputTokens.shape.maximum, 4_000)
  })

  it('reads the `provider/model` string and the single route installations saved as a list of one, so such a boot works', () => {
    const legacy = Schema.decodeUnknownSync(ThreadTitlesConfig)({ model: 'anthropic/claude-haiku-4.5' })
    assert.deepStrictEqual(legacy.model, [{ model: 'anthropic/claude-haiku-4.5', account: null, effort: null }])
    assert.isTrue(TitleRoutes.automatic(legacy), 'the default automatic keeps titling, with the account and effort the model decides')
    const route = Schema.decodeUnknownSync(ThreadTitlesConfig)({ model: { model: 'claude-code/haiku', account: 'work', effort: 'low' } })
    assert.deepStrictEqual(route.model, [{ model: 'claude-code/haiku', account: 'work', effort: 'low' }])
    // The list keeps its order and a switched-off row, and saving writes the list, not the shape it was read from.
    const list = Schema.decodeUnknownSync(ThreadTitlesConfig)({
      model: [
        { model: 'scripted/titler', account: null, effort: null },
        { model: 'claude-code/haiku', account: 'work', effort: 'low', enabled: false },
      ],
    })
    assert.deepStrictEqual(list.model, [
      { model: 'scripted/titler', account: null, effort: null },
      { model: 'claude-code/haiku', account: 'work', effort: 'low', enabled: false },
    ])
    assert.deepStrictEqual(Schema.encodeUnknownSync(ThreadTitlesConfig)(legacy).model, [{ model: 'anthropic/claude-haiku-4.5', account: null, effort: null }])
    assert.deepStrictEqual(TitleRoutes.from(legacy.model), [{ model: 'anthropic/claude-haiku-4.5', account: null, effort: null }])
    assert.deepStrictEqual(
      TitleRoutes.enabled(list).map(each => each.model),
      ['scripted/titler'],
    )
  })

  it('titles automatically for when-model with a model, always, and never for only-when-asked', () => {
    const model = { model: 'scripted/titler', account: null, effort: null }
    assert.isFalse(TitleRoutes.automatic({}))
    assert.isTrue(TitleRoutes.automatic({ model }))
    assert.isFalse(TitleRoutes.automatic({ automatic: 'model' }))
    assert.isTrue(TitleRoutes.automatic({ automatic: 'model', model }))
    assert.isTrue(TitleRoutes.automatic({ automatic: 'always' }))
    assert.isTrue(TitleRoutes.automatic({ automatic: 'always', model }))
    assert.isFalse(TitleRoutes.automatic({ automatic: 'asked' }))
    assert.isFalse(TitleRoutes.automatic({ automatic: 'asked', model }))
  })
})
