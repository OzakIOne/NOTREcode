import { assert, it } from '@effect/vitest'
import { ImportDetails } from '@notrecode/outside-sync/contracts'
import { freshComments, syncImports } from '@notrecode/outside-sync/imports'
import { makeMemoryRemote } from '@notrecode/outside-sync/testing'
import { Effect, Option, Schema, Semaphore } from 'effect'

it.effect('the same remote id updates within one source and imports independently in another', () =>
  Effect.gen(function* () {
    const remote = yield* makeMemoryRemote()
    const comment = { id: 'issuecomment-7', author: 'octo', body: 'details', at: 1 }
    yield* remote.edit('acme/app#2', { labels: ['needs review', 'bug'], comments: [comment] })
    const writes = yield* Semaphore.make(1)
    const rows = new Map<string, ImportDetails>()
    const fetch = Effect.map(remote.pull({ cursor: null }), page => ({
      complete: page.complete,
      issues: page.items.map(entity => Schema.decodeUnknownSync(ImportDetails)({ ...entity.fields, key: entity.remoteId })),
    }))
    const run = (source: string) =>
      syncImports({
        source,
        fetch,
        linked: Array.from(rows.values()),
        externalId: (row: ImportDetails) => row.key,
        serialized: Semaphore.withPermit(writes),
        push: undefined,
        find: key => Effect.succeed(Option.fromNullishOr(rows.get(key.source + '/' + key.externalId))),
        create: issue =>
          Effect.sync(() => {
            assert.isFalse(rows.has(source + '/' + issue.key))
            rows.set(source + '/' + issue.key, issue)
          }),
        update: (row, issue) =>
          Effect.sync(() => {
            const added = freshComments(issue, new Set(row.comments.map(each => each.id)))
            rows.set(source + '/' + issue.key, { ...issue, comments: [...row.comments, ...added] })
          }),
        missing: () => Effect.die('the remote still has the issue'),
      })
    yield* run('gh')
    yield* remote.edit('acme/app#2', { comments: [comment, comment, { ...comment, id: 'issuecomment-8' }] })
    yield* run('gh')
    yield* run('other')
    assert.strictEqual(rows.size, 2)
    assert.deepStrictEqual(rows.get('gh/acme/app#2')?.labels, ['needs review', 'bug'])
    assert.deepStrictEqual(
      rows.get('gh/acme/app#2')?.comments.map(each => each.id),
      ['issuecomment-7', 'issuecomment-8'],
    )
  }),
)
