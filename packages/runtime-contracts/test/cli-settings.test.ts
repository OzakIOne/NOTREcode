import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { readFileSettings } from '../src/cli-settings.ts'

/** A scratch home holding `config.json` with `text`, removed with the test's scope. */
const homeWith = (text: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-cli-settings-' })
    if (text !== undefined) yield* fs.writeFileString(path.join(home, 'config.json'), text)
    return home
  })

describe('the pre-boot settings reader', () => {
  it.effect('reads tui.mouse and the cli section from one file', () =>
    Effect.gen(function* () {
      const home = yield* homeWith(JSON.stringify({ tui: { mouse: false }, cli: { defaultInterface: 'tui' } }))
      const read = yield* readFileSettings({ home })
      assert.isFalse(read.settings.tui?.mouse)
      assert.strictEqual(read.settings.cli?.defaultInterface, 'tui')
      assert.isUndefined(read.malformed)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('answers the defaults for a missing file, and names a malformed one', () =>
    Effect.gen(function* () {
      const missing = yield* readFileSettings({ home: yield* homeWith(undefined) })
      assert.deepStrictEqual(missing, { settings: {}, malformed: undefined })
      const home = yield* homeWith('{"cli": {"defaultInterface": 3}}')
      const malformed = yield* readFileSettings({ home })
      assert.deepStrictEqual(malformed.settings, {})
      assert.include(malformed.malformed ?? '', 'config.json')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
