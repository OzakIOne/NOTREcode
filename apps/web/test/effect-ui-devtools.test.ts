import type { DevToolsVite } from '@effect/ui-devtools/node'
import { assert, describe, it } from '@effect/vitest'
import type { InlineConfig } from 'vite'
import { webViteConfig } from '../src/vite-config.ts'

const root = new URL('..', import.meta.url).pathname

/** The config's Effect UI devtools plugin, when the config holds one. */
const devtoolsPlugin = (config: InlineConfig): DevToolsVite.Plugin | undefined => {
  const found = (config.plugins ?? [])
    .flat()
    .find(plugin => typeof plugin === 'object' && plugin !== null && 'name' in plugin && plugin.name === 'effect-ui-devtools')
  // SAFETY: `effect-ui-devtools` is the name of exactly one plugin, the one `vite-config.ts` builds with `DevToolsVite.plugin`.
  return found as DevToolsVite.Plugin | undefined
}

/** The dev config as a dev server started with `env` in its environment builds it. */
const devConfig = (env: Readonly<Record<string, string | undefined>>) => devtoolsPlugin(webViteConfig({ root, env }))

describe('Effect UI devtools', () => {
  it('stays off unless the dev server is started with NOTRECODE_EFFECT_UI_DEVTOOLS=1', () => {
    assert.isUndefined(devConfig({}), 'the dev config carries the devtools with no flag set')
    for (const value of ['0', 'true', 'yes', 'on', '01', '']) {
      assert.isUndefined(devConfig({ NOTRECODE_EFFECT_UI_DEVTOOLS: value }), `NOTRECODE_EFFECT_UI_DEVTOOLS=${value} turned the devtools on`)
    }
    assert.strictEqual(devConfig({ NOTRECODE_EFFECT_UI_DEVTOOLS: '1' })?.name, 'effect-ui-devtools')
  })

  it('never applies to a build, and a build config holds no devtools at all', () => {
    assert.strictEqual(devConfig({ NOTRECODE_EFFECT_UI_DEVTOOLS: '1' })?.apply({}, { command: 'build' }), false, 'the devtools plugin applies to a build')
    // A build passes no environment to the config (`buildWeb`), so the flag in the shell cannot reach it either.
    assert.isUndefined(devtoolsPlugin(webViteConfig({ root })))
  })
})
