import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { checkPayloadFlags } from '../src/cli/drop.ts'

/**
 * The payload flags of `notre drop send`: one send carries one payload, and two at once are refused before anything is
 * read or called (`--text` with a file must never send the file name as the text). The send's own flow is proven
 * between two installations in `drop-machines.system.test.ts`.
 */

const refused = (options: { source?: string; text?: string; secret?: boolean }) =>
  checkPayloadFlags({ source: options.source, text: options.text, secret: options.secret === true }).pipe(Effect.flip)

describe('notre drop send payload flags', () => {
  it.effect('a file argument and --text together are refused, and the hint names both ways to send', () =>
    Effect.gen(function* () {
      const error = yield* refused({ source: 'notes.txt', text: 'ABCD-EFGH' })
      assert.strictEqual(error.code, 'invalid_value')
      assert.include(error.message, 'notes.txt')
      assert.include(error.message, 'two payloads')
      assert.include(error.hint, 'notre drop send <target> <file>')
      assert.include(error.hint, 'notre drop send <target> --text')
    }),
  )

  it.effect('a mistyped file name with --text is refused, never sent as the text', () =>
    Effect.gen(function* () {
      const error = yield* refused({ source: 'notse.txt', text: 'notse.txt' })
      assert.include(error.message, 'notse.txt')
      assert.include(error.message, 'two payloads')
    }),
  )

  it.effect('a file named as stdin with --text is refused too', () =>
    Effect.gen(function* () {
      const error = yield* refused({ source: '-', text: 'ABCD-EFGH' })
      assert.include(error.message, 'two payloads')
    }),
  )

  it.effect('--text with --secret is refused, and the hint sends a secret at the prompt', () =>
    Effect.gen(function* () {
      const error = yield* refused({ text: 'ABCD-EFGH', secret: true })
      assert.include(error.message, '--text and --secret')
      assert.include(error.hint, 'notre drop send <target> --secret')
    }),
  )

  it.effect('an empty --text is refused: nothing is sent for an empty argument', () =>
    Effect.gen(function* () {
      const error = yield* refused({ text: '' })
      assert.include(error.message, '--text is empty')
      assert.include(error.hint, 'notre drop send <target> --text "ABCD-EFGH"')
    }),
  )

  it.effect('a secret named as a file is refused with the send hint', () =>
    Effect.gen(function* () {
      const error = yield* refused({ source: 'key.txt', secret: true })
      assert.include(error.message, 'a secret is typed, never read from a file')
      assert.include(error.hint, 'notre drop send <target> --secret')
    }),
  )

  it.effect('--text alone, or a file alone, passes the flags check', () =>
    Effect.gen(function* () {
      yield* checkPayloadFlags({ source: undefined, text: 'ABCD-EFGH', secret: false })
      yield* checkPayloadFlags({ source: 'notes.txt', text: undefined, secret: false })
      yield* checkPayloadFlags({ source: undefined, text: undefined, secret: false })
    }),
  )
})
