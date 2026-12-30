import { assert, it } from '@effect/vitest'
import { Effect } from 'effect'
import { DeviceFiles, type FileRow } from '../src/ui/device-files.ts'

const image = { name: 'one.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,YQ==', size: 1, imageRef: '@Image1' }

it.effect('a fresh device reader restores the bytes and bindings, then drops abandoned generations only', () =>
  Effect.gen(function* () {
    const rows = new Map<string, FileRow>()
    const writer = DeviceFiles.memory(rows)
    const files = [image, { ...image, name: 'two.png', upload: 'old' }]
    yield* writer.save('a', files)
    yield* writer.save('b', [image])
    const reader = DeviceFiles.memory(rows)
    assert.deepStrictEqual(yield* reader.read('a'), [image, { ...image, name: 'two.png' }])
    yield* reader.clean(key => key === 'b')
    assert.isFalse(rows.has('a'))
    assert.deepStrictEqual(yield* reader.read('b'), [image])
  }),
)

it.effect('over-limit and refused saves leave the previous files intact and give a sendable recovery', () =>
  Effect.gen(function* () {
    const rows = new Map<string, FileRow>()
    const store = DeviceFiles.memory(rows, 1)
    yield* store.save('a', [image])
    assert.include(yield* Effect.flip(store.save('a', [image, image])), 'send')
    assert.include(yield* Effect.flip(DeviceFiles.memory(rows, 10, true).save('a', [image])), 'send')
    assert.deepStrictEqual(yield* store.read('a'), [image])
  }),
)

it.effect('a draft larger than the inline limit survives a reload with its smaller companion', () =>
  Effect.gen(function* () {
    const rows = new Map<string, FileRow>()
    const large = { ...image, size: 9 * 1024 * 1024, dataUrl: 'data:image/png;base64,' + 'AAAA'.repeat(3 * 1024 * 1024) }
    yield* DeviceFiles.memory(rows).save('large', [image, large])
    const files = yield* DeviceFiles.memory(rows).read('large')
    assert.strictEqual(files.length, 2)
    assert.strictEqual(files[1]?.dataUrl === large.dataUrl, true)
    assert.deepStrictEqual(files[0], image)
  }),
)

it.effect('a draft file whose generation is gone cannot be restored from an old read', () =>
  Effect.gen(function* () {
    const rows = new Map<string, FileRow>()
    const store = DeviceFiles.memory(rows)
    yield* store.save('old', [image])
    const result = yield* store.read('old', () => false)
    assert.deepStrictEqual(result, [])
  }),
)

it.effect('a record that is not on the device is a gone record, not a refusal, so the draft can let go of it', () =>
  Effect.gen(function* () {
    const gone = yield* DeviceFiles.memory(new Map())
      .read('cleared')
      .pipe(Effect.catchTag('DraftFilesGone', error => Effect.succeed(`${error.message} ${error.hint}`)))
    assert.strictEqual(gone, 'Could not restore the draft files on this device. Reattach them before sending.')
  }),
)
