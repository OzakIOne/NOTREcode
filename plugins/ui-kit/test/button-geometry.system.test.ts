import { assert, describe, it } from '@effect/vitest'
import { densityNames, densitySizes, sizeTokens } from '@notrecode/design/tokens'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { desktop, openSession, phone, platform } from '@notrecode/web-plugin/testing'
import { Effect } from 'effect'

// RED8: measure the shared class even when a panel hides its actions until a row opens.
// These are ordinary actions. dock-fit checks the separate turn-mark exception and both rail steps.

describe('web: button geometry in narrow panes', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'ghost actions keep a 28 px target at both densities',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Ready'] }]))
          const failures: string[] = []
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            for (const density of densityNames) {
              const measurements = yield* Effect.promise(() =>
                page.evaluate(
                  ({ density, sizes, classes }) => {
                    const root = document.documentElement
                    const previous = root.getAttribute('data-density')
                    const pane = document.createElement('div')
                    pane.style.cssText = 'position:fixed;inset:0 auto auto 0;display:flex;align-items:flex-start'
                    document.body.append(pane)
                    try {
                      root.setAttribute('data-density', density)
                      for (const [name, value] of Object.entries(sizes)) pane.style.setProperty(`--notre-size-${name}`, value)
                      const button = document.createElement('button')
                      button.className = classes
                      button.textContent = 'Edit'
                      pane.append(button)
                      return [264, 360].map(width => {
                        pane.style.width = `${width}px`
                        return { width, height: button.getBoundingClientRect().height }
                      })
                    } finally {
                      pane.remove()
                      if (previous === null) root.removeAttribute('data-density')
                      else root.setAttribute('data-density', previous)
                    }
                  },
                  { density, sizes: densitySizes[density], classes: buttonClasses.ghostSm },
                ),
              )
              const tap = density === 'compact' ? densitySizes.compact.tap : sizeTokens.tap
              const minimum = viewport.touch ? Number.parseFloat(tap) : 28
              for (const { width, height } of measurements) {
                if (height < minimum - 0.5) failures.push(`${viewport.name} ${density} ${width}px ghostSm: ${height}px < ${minimum}px`)
              }
            }
          }
          assert.deepStrictEqual(pageErrors, [])
          assert.deepStrictEqual(failures, [], 'buttons below the dock height minimum')
        }).pipe(Effect.scoped),
      // Start the scratch web server and connect desktop and touch browser contexts.
      60_000,
    )
  })
})
