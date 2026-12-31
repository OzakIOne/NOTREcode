import { assert, describe, it } from '@effect/vitest'
import { PairedServers, WebServer, WebUrl } from '@notrecode/runtime-contracts/servers'
import { Schema } from 'effect'

/**
 * The servers pairing is the paired-servers plugin's own setting, and the CLI reads it for `--server` on every remote call: that read
 * costs the whole plugin unless the shape lives in a contract anybody may import. That the CLI reads the contract is checked in
 * `tooling/tree-rules/test/shared-contracts.test.ts`.
 */
describe('the servers setting, read without the paired-servers plugin', () => {
  it('decodes a pairing from the contract subpath alone, refusing an address that is not http(s) and a token that is not a reference', () => {
    const paired = Schema.decodeUnknownSync(WebServer)({ name: 'vps', url: 'https://box.tail1234.ts.net:7340', token: 'secret:SERVER_VPS' })
    assert.strictEqual(paired.name, 'vps')
    assert.isFalse(Schema.is(WebUrl)('javascript:alert(1)'), 'a stored address is an http(s) URL')
    assert.isFalse(Schema.is(WebServer)({ name: 'vps', url: 'https://box.tail1234.ts.net:7340', token: 'mws_a_token' }), 'a token is only a reference')
    // An installation that never paired a server is not malformed: the field is optional, and the answer is none.
    assert.deepStrictEqual(Schema.decodeUnknownSync(PairedServers)({}), {})
  })
})
