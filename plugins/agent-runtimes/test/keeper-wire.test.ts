import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { ClientFrame, KeeperEnd, KeeperFrame, keeperProtocol, KeeperRecord, KeeperSpec, SpoolEntry } from '../src/keeper/wire.ts'

/**
 * The native keeper is built apart from the server and knows one version of these formats. A change that keeps the
 * version would let an older one hold a turn whose frames it does not understand.
 */
describe('the keeper formats', () => {
  it.effect('change only together with their version', () =>
    Effect.gen(function* () {
      const formats = [KeeperSpec, ClientFrame, KeeperFrame, KeeperRecord, SpoolEntry, KeeperEnd].map(format => Schema.toJsonSchemaDocument(format))
      const digest = yield* Digest.Digest
      const hash = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(JSON.stringify(formats)))
      assert.deepStrictEqual(
        { version: keeperProtocol, formats: hash.slice(0, 16) },
        { version: 6, formats: 'a822eec217fc1798' },
        'a format changed: raise keeperProtocol and PROTOCOL in native/helper.blood, teach the native keeper the change, add the open line for its rebuild to plans/work/native-keeper.md, then record both here',
      )
    }).pipe(Effect.provide(Digest.layerWebCrypto)),
  )

  it('reads a running session from before the upgrade and keeps live command IDs from either keeper', () => {
    const record = { runId: 'session', pid: 1, port: 2, token: 'fixture', childPid: null, owner: { home: 'scratch', pid: 3 }, account: null }
    const counts = { tasks: 2, polls: 1 }
    for (const background of [counts, { ...counts, callIds: ['bash', 'monitor'] }]) {
      assert.deepStrictEqual(Schema.decodeUnknownSync(KeeperRecord)({ ...record, background }).background, background)
    }
  })

  it.effect('have the same version in the native keeper', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const source = yield* fs.readFileString(`${import.meta.dirname}/../native/helper.blood`)
      assert.strictEqual(/^priv const PROTOCOL: i64 = (\d+)$/mu.exec(source)?.[1], String(keeperProtocol))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  /**
   * On 2026-12-25 the built-in keeper kept a stopped session's lines no server had stored, and the native one, with the
   * same version, still deleted them. No format had changed, so nothing said so.
   */
  it.effect('are kept and deleted by the native keeper by the same rules', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const digest = yield* Digest.Digest
      const read = (file: string) => fs.readFileString(`${import.meta.dirname}/../${file}`)
      const code = (text: string) =>
        text
          .replace(/\/\*[\s\S]*?\*\//gu, '')
          .replace(/^\s*\/\/.*$/gmu, '')
          .replace(/\s+/gu, '')
      const main = (yield* read('src/keeper/keeper-main.ts'))
        .split('\n')
        .filter(line => /\blog\.|\bholding\b|\bsettled\b|holdUnwritten|spec\.spool/u.test(line) && !/^\s*(?:\*|\/[*/])/u.test(line))
      const rules = [yield* read('src/keeper/line-log.ts'), yield* read('src/keeper/log-notice.ts'), main.join('\n')].map(code)
      const hash = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(rules.join('\n')))
      const native = /as the built-in keeper with this fingerprint does.*: ([0-9a-f]{16})$/mu.exec(yield* read('native/helper.blood'))?.[1]
      assert.strictEqual(
        native,
        hash.slice(0, 16),
        'what the built-in keeper keeps or deletes changed: teach native/helper.blood the same and raise keeperProtocol and PROTOCOL, so an older native keeper is not used. Only when the behavior is the same as before, record the new fingerprint there and nothing else',
      )
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto))),
  )
})
