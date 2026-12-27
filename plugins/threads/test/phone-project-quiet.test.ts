import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Under `threads.phoneHeader: 'project'` on a phone: a message's time and Copy take no height until the message is
 * touched, focused or holds the keyboard, and the newest answer keeps them; the header leaves out its model chip when
 * the composer already names the model. Read from the recipes, as the stylesheet rules are.
 */
const recipe = (source: string, name: string) => {
  const start = source.indexOf(`  ${name}: css.class({`)
  assert.isAtLeast(start, 0, `the ${name} recipe exists`)
  return source.slice(start, source.indexOf('\n  }),', start))
}

describe('the phone project thread’s quiet rows', () => {
  it.effect('a message’s actions take no height until the message is touched, focused or is the newest answer', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = yield* fs.readFileString(path.resolve(import.meta.dirname, '../src/ui/timeline-component.ts'))
      const actions = recipe(source, 'actions')
      assert.match(actions, /\[data-phone-header="project"\] &': \{\s*opacity: 0,\s*minHeight: 0,\s*maxHeight: 0,\s*marginTop: 0,\s*overflow: 'hidden',?\s*\}/u)
      assert.match(actions, /\[data-phone-header="project"\] &:focus-within/u)
      assert.match(actions, /\[data-phone-header="project"\] &\[data-last="true"\]/u)
      assert.match(actions, /\[data-phone-header="project"\] \[data-turn\]:is\(:active, :focus-within\) &/u)
      // The reveal restores the row and its room.
      assert.match(actions, /opacity: 1,\s*minHeight: '24px',\s*maxHeight: 'none',\s*marginTop: 0\.5,\s*overflow: 'visible'/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('the header leaves out the model chip beside its ⋯ when the composer already names the model', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = yield* fs.readFileString(path.resolve(import.meta.dirname, '../src/ui/thread-panel-part.ts'))
      const panel = recipe(source, 'panel')
      assert.match(panel, /&\[data-phone-header="project"\]:has\(\[data-part="composer-card"\] \[id\^="model-chip"\]\) \[data-route-sheet-trigger\]/u)
      assert.match(panel, /&\[data-phone-header="project"\]:has\(\[data-part="composer-card"\] \[id\^="model-chip"\]\) \[data-route-chip\]/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
