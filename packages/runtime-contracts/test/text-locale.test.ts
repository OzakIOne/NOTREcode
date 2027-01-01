import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { runChild } from '@notrecode/kernel-test/child'

/** Prints one stamp's day heading, row clock and full date, as a process started in the reader's language writes them. */
const program = (text: string) => `
import { TextKit } from ${JSON.stringify(text)}
const now = new Date(2026, 11, 12, 18, 0).getTime()
const at = new Date(2026, 11, 9, 8, 5).getTime()
console.log([TextKit.day({ at, now }), TextKit.clock({ at, now }), TextKit.fullDate({ at })].join('\\n'))
`

/**
 * The other date tests build what they expect with the same default locale as the product, so they pass on a host of any
 * language, and would still pass if the product wrote English for everyone. This one names the language. The locale is
 * read once, as a process starts: setting it inside a running test changes nothing, so the words come from a child.
 */
describe('date words in the reader’s language', () => {
  it.effect('a French reader gets French dates, an American one English dates', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const url = yield* path.toFileUrl(path.resolve(import.meta.dirname, '..', 'src', 'text.ts'))
      const said = (locale: string) =>
        runChild({ command: 'node', args: ['--input-type=module', '--eval', program(url.href)], env: { LC_ALL: locale } }).pipe(
          Effect.map(run => (run.exitCode === 0 ? run.stdout.trim().split('\n') : [run.stderr])),
        )
      const [french, english] = yield* Effect.all([said('fr_FR.UTF-8'), said('en_US.UTF-8')], { concurrency: 2 })
      assert.deepStrictEqual(french, ['9 déc.', '9 déc., 8:05', 'mercredi 9 décembre 2026 à 08:05:00'])
      assert.strictEqual(english[0], 'Dec 9')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
