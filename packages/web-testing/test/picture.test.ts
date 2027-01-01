import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect } from 'effect'
import { namesIn, trueMachineNames } from '../src/picture.ts'

describe('a picture for the repository', () => {
  it('is refused for the name of the machine it was taken on, as a whole word in any case', () => {
    const names = ['build-box.local', 'build-box']
    assert.deepStrictEqual(namesIn({ text: 'Answered on build-box.local · scripted', names }), names)
    assert.deepStrictEqual(namesIn({ text: 'Build-box is up', names }), ['build-box'])
    assert.deepStrictEqual(namesIn({ text: 'rebuild-box, on my-machine', names }), [], 'a name that only ends a word is another machine')
  })

  it('is refused for the name of the machine with a suffix, where a word starts with it', () => {
    const names = ['build-box']
    assert.deepStrictEqual(namesIn({ text: 'build-box-2 is up', names }), ['build-box'], 'a suffix with a hyphen')
    assert.deepStrictEqual(namesIn({ text: 'Where: build-box2 · scripted', names }), ['build-box'], 'a suffix with digits')
  })

  it.effect('is taken where the machine is called `my-machine`, and the check still knows its true name', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* (yield* Host).hostname, 'my-machine')
      const names = yield* trueMachineNames
      assert.isAbove(names.length, 0)
      assert.notInclude(names, 'my-machine')
    }),
  )
})
