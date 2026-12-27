import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/** The composer’s agent chip folds out of the row under a phone’s project header and the New page’s quiet controls while it is the default profile. */
describe('the agent chip on a quiet phone composer', () => {
  it.effect('hides only the default profile’s chip, tucked unseen at the card’s start for its folded menu entry', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = yield* fs.readFileString(path.resolve(import.meta.dirname, '../src/ui/tools.ts'))
      const start = source.indexOf('  trigger: css.class({')
      assert.isAtLeast(start, 0, 'the trigger recipe exists')
      const trigger = source.slice(start, source.indexOf('\n  }),', start))
      assert.include(trigger, ':is([data-phone-header="project"], [data-new-page-choosers]) &')
      assert.match(trigger, /&\[data-agent-default\]/u)
      assert.match(trigger, /visibility: 'hidden'/u)
      assert.match(source, /data-agent-default/u, 'only the default profile wears the folded marker')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
