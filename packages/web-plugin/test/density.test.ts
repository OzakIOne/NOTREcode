// @vitest-environment happy-dom
import { sizeTokens } from '@notrecode/design/tokens'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Density } from '../src/density.ts'

const sizeVariable = (name: string) => document.documentElement.style.getPropertyValue(`--notre-size-${name}`)

describe('the page density (web.density)', () => {
  it.effect('compact sets the root attribute and every size variable it names, comfortable takes them back to the tokens', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* Density.set('compact'), 'compact')
      assert.strictEqual(document.documentElement.getAttribute('data-density'), 'compact')
      assert.strictEqual(sizeVariable('tap'), '36px', 'a touch seat shrinks from 44 to 36')
      assert.strictEqual(sizeVariable('control-md'), '28px', 'a desk control shrinks from 32 to 28')
      assert.strictEqual(Density.remembered(), 'compact', 'this browser wears it again before the first read')
      assert.strictEqual(yield* Density.set('comfortable'), 'comfortable')
      assert.strictEqual(document.documentElement.getAttribute('data-density'), 'comfortable')
      for (const name of Object.keys(sizeTokens)) assert.strictEqual(sizeVariable(name), '', `--notre-size-${name} falls back to the stylesheet's token`)
    }),
  )

  it.effect('a value it does not know is comfortable', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* Density.follow(Density.decode('cosy')), 'comfortable')
      assert.strictEqual(yield* Density.follow(Density.decode(undefined)), 'comfortable')
    }),
  )
})
