import { assert, describe, it } from '@effect/vitest'
import { antigravityProtocol } from '../src/protocol-antigravity.ts'
import { commandcodeProtocol } from '../src/protocol-commandcode.ts'
import { copilotProtocol } from '../src/protocol-copilot.ts'
import { piProtocol } from '../src/protocol-pi.ts'
import { vibeProtocol } from '../src/protocol-vibe.ts'
import { codexProtocol } from '../src/protocols.ts'

describe('dash-prefixed prompts stay literal', () => {
  for (const sessionId of [null, 'session']) {
    for (const prompt of ['- item', '--help', '-']) {
      it(`${sessionId ?? 'new'} sends ${prompt} as data`, () => {
        const input = { prompt, sessionId, fullAccess: false, model: null }
        const args = codexProtocol.args({ ...input, images: [{ path: '/picture.png', mediaType: 'image/png', base64: 'iVBO' }] })
        assert.deepStrictEqual(args.slice(-3), ['--image=/picture.png', '--', prompt])
        assert.equal(codexProtocol.stdin(prompt), prompt === '-' ? '-' : null)
        assert.deepStrictEqual(piProtocol.args(input).slice(-2), ['--', prompt])
        for (const protocol of [antigravityProtocol, commandcodeProtocol]) {
          assert.include(protocol.args(input), `--print=${prompt}`)
        }
        for (const protocol of [copilotProtocol, vibeProtocol]) {
          assert.include(protocol.args(input), `--prompt=${prompt}`)
        }
      })
    }
  }
})
