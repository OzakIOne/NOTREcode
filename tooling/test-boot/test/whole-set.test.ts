import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { TestBoot } from '@notrecode/runtime/test-boot'
import { waiting } from '../rows.ts'
import wholeSet from '../whole-set.json' with { type: 'json' }

/** Lower it with every package you record; a new package records its boots instead of joining the list. */
const notRecordedYet = 48
/** Tests whose subject is every plugin at once. */
const aboutTheWholeSet = 1

describe('the written list of tests that boot every built-in', () => {
  it.live('names existing files and packages, each with a reason, and none that has a record', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const wrong = yield* Effect.filter(Object.entries(wholeSet), ([listed, reason]) =>
        Effect.gen(function* () {
          const recorded = TestBoot.packageOf(listed) === undefined && (yield* fs.exists(path.join(root, listed, TestBoot.recordFile)))
          const exists = yield* fs.exists(path.join(root, listed))

          return reason.trim() === '' || recorded || !exists
        }),
      )
      assert.deepStrictEqual(wrong, [], 'gone, without a reason, or recorded: delete these rows from tooling/test-boot/whole-set.json')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it('only shrinks', () => {
    const left = Object.values(wholeSet).filter(reason => reason === waiting).length
    assert.strictEqual(left, notRecordedYet, 'fewer: lower notRecordedYet. More: run node --run test:boot -- <package> instead of listing it')
    const subjects = Object.keys(wholeSet).length - left
    assert.strictEqual(subjects, aboutTheWholeSet, 'fewer: lower aboutTheWholeSet. More: a new test boots what it uses, so record it')
  })
})
