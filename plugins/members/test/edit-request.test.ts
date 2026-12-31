import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { notifyPublish, notifyResolve, PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { threadsPlugin } from '@notrecode/threads'
import { messagesSend } from '@notrecode/threads/contracts'
import { Effect, Exit, Ref } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import {
  membersAdd,
  orgsCreate,
  threadsAccess,
  threadsDecide,
  threadsRequest,
  threadsRequests,
  threadsShare,
  threadsUnshare,
  type ThreadGrant,
} from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { alice, bob, createThread, database, root, text } from './harness.ts'

const minute = 60_000
const day = 24 * 60 * minute
const start = 1_700_000_000_000

/** A stand-in for the notification center: it records what members publishes and resolves, and accepts it all. */
const recordingCenter = Effect.gen(function* () {
  const published = yield* Ref.make<ReadonlyArray<typeof notifyPublish.input.Type>>([])
  const resolved = yield* Ref.make<ReadonlyArray<typeof notifyResolve.input.Type>>([])
  const center = definePlugin({
    id: 'notification-recorder',
    version: '0.0.0',
    operations: [notifyPublish, notifyResolve],
    setup: Effect.succeed([
      contribute(notifyPublish).impl({
        name: 'recorder',
        run: input =>
          Effect.as(
            Ref.update(published, events => [...events, input]),
            PublishReceipt.make({ _tag: 'Accepted' }),
          ),
      }),
      contribute(notifyResolve).impl({
        name: 'recorder',
        run: input =>
          Effect.as(
            Ref.update(resolved, events => [...events, input]),
            PublishReceipt.make({ _tag: 'Accepted' }),
          ),
      }),
    ]),
  })

  // `root` owns `acme`: alice and carol are members; bob is not, so a share decides everything he may do.
  const kernel = yield* makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] }), center])
  yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
  yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
  yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'carol', role: 'member' }).pipe(withInvocation(root))

  return { kernel, published, resolved }
})

/** A membership refusal's reason, or the kernel error's tag when the refusal is another one. */
const why = (error: { readonly _tag: string; readonly reason?: string }) => (error._tag === 'MembersFailure' ? error.reason : error._tag)

describe('an ask to edit', () => {
  it.effect('is allowed into read and edit for a week: the shared panels alone, never a message to the agents or steer', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)

      const asked = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      assert.deepInclude(asked, { kind: 'write', minutes: 7 * 24 * 60, status: 'pending', createdBy: 'bob', decidedBy: null })

      const allowed = yield* kernel.invoke(threadsDecide, { request: asked.id, allow: true }).pipe(withInvocation(alice))
      assert.deepInclude(allowed, { status: 'allowed', decidedBy: 'alice', until: start + 7 * day })

      const access = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))
      assert.deepStrictEqual(
        access.grants.map(grant => [grant.participant, grant.rights, grant.until]),
        [['bob', ['read', 'edit'], start + 7 * day]],
        'the grant is read and edit, with the week the ask asked for',
      )
      assert.include(access.rights, 'edit', 'bob may now change the shared panels')
      assert.notInclude(access.rights, 'queue', 'an ask to edit never gives queue')
      assert.notInclude(access.rights, 'steer', 'an ask to edit never gives steer')

      const sent = yield* Effect.flip(kernel.invoke(messagesSend, { thread: thread.id, parts: [text('ship it')] }).pipe(withInvocation(bob)))
      assert.strictEqual(sent._tag, 'OperationDenied', 'an allowed editor may not send a message to the agents')

      const steer = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'steer' }).pipe(withInvocation(bob))
      assert.strictEqual(steer.status, 'pending', 'bob still lacks steer, so he may ask for it')

      // After the week the grant stops standing: the access every panel's set and watch is checked against is gone.
      yield* TestClock.setTime(start + 7 * day + minute)
      const expired = yield* Effect.exit(kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob)))
      assert.isTrue(Exit.isFailure(expired), 'past the week bob may no longer edit, nor look')
    }).pipe(Effect.provide(database)),
  )

  it.effect('adds edit to a standing look-only share, which is still there after the week', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)
      yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read'] }).pipe(withInvocation(alice))
      const asked = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: asked.id, allow: true }).pipe(withInvocation(alice))
      const during = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))
      assert.includeMembers([...during.rights], ['read', 'edit'], 'during the week')
      yield* TestClock.setTime(start + 7 * day + minute)
      const after = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))
      assert.sameMembers([...after.rights], ['read'], 'after the week')
    }).pipe(Effect.provide(database)),
  )

  it.effect('answers a standing share and when the lent edit ends beside it, and a role picked afterwards keeps none of the loan', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)
      yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read'] }).pipe(withInvocation(alice))
      const asked = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: asked.id, allow: true }).pipe(withInvocation(alice))
      const bobs = (access: { readonly grants: ReadonlyArray<ThreadGrant> }) =>
        access.grants
          .filter(grant => grant.participant === 'bob')
          .map(grant => ({ rights: [...grant.rights].sort(), until: grant.until ?? null, lent: grant.lent ?? [] }))

      const during = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        bobs(during),
        [{ rights: ['edit', 'read'], until: null, lent: [{ rights: ['read', 'edit'], until: start + 7 * day }] }],
        'the share stands with no end of its own; the loan says when edit ends',
      )
      yield* TestClock.setTime(start + 7 * day + minute)
      const after = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(alice))
      assert.deepStrictEqual(bobs(after), [{ rights: ['read'], until: null, lent: [] }], 'after the loan ends, only the share')

      // A role picked in Share sends that role's rights: a loan running then is ended, never stored as bob's own.
      const again = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: again.id, allow: true }).pipe(withInvocation(alice))
      yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read', 'comment'] }).pipe(withInvocation(alice))
      const picked = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(alice))
      assert.deepStrictEqual(bobs(picked), [{ rights: ['comment', 'read'], until: null, lent: [] }], 'the picked role alone, with no end')
    }).pipe(Effect.provide(database)),
  )

  it.effect('keeps comment on a standing comment share during the week and after', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)
      yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read', 'comment'] }).pipe(withInvocation(alice))
      const asked = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: asked.id, allow: true }).pipe(withInvocation(alice))
      const during = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))
      assert.includeMembers([...during.rights], ['read', 'comment', 'edit'], 'during the week')
      yield* TestClock.setTime(start + 7 * day + minute)
      const after = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))
      assert.sameMembers([...after.rights], ['read', 'comment'], 'after the week')
    }).pipe(Effect.provide(database)),
  )

  it.effect('ends each right on its own time: a later share keeps its deadline after a shorter ask, a sooner one ends on its day', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const later = yield* createThread(kernel, alice)
      const sooner = yield* createThread(kernel, alice)
      yield* kernel.invoke(threadsShare, { thread: later.id, with: 'bob', rights: ['read', 'comment'], until: start + 7 * day }).pipe(withInvocation(alice))
      yield* kernel.invoke(threadsShare, { thread: sooner.id, with: 'bob', rights: ['read', 'comment'], until: start + 2 * day }).pipe(withInvocation(alice))
      // The ask on `later` lasts three days, so it ends before the share's own deadline; the one on `sooner` outlasts its share.
      yield* TestClock.setTime(start + minute)
      const onSooner = yield* kernel.invoke(threadsRequest, { thread: sooner.id, kind: 'write' }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: onSooner.id, allow: true }).pipe(withInvocation(alice))
      const onLater = yield* kernel.invoke(threadsRequest, { thread: later.id, kind: 'write', minutes: 3 * 24 * 60 }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: onLater.id, allow: true }).pipe(withInvocation(alice))

      yield* TestClock.setTime(start + 3 * day + 2 * minute)
      const kept = yield* kernel.invoke(threadsAccess, { thread: later.id }).pipe(withInvocation(bob))
      assert.sameMembers([...kept.rights], ['read', 'comment'], 'the comment share stands once the three days end')
      assert.deepStrictEqual(
        kept.grants.map(grant => [grant.participant, grant.until]),
        [['bob', start + 7 * day]],
        'with its own deadline',
      )
      const during = yield* kernel.invoke(threadsAccess, { thread: sooner.id }).pipe(withInvocation(bob))
      assert.sameMembers([...during.rights], ['read', 'edit'], 'comment ended on day 2 while the week of editing runs')

      yield* TestClock.setTime(start + 7 * day + 2 * minute)
      const gone = yield* Effect.exit(kernel.invoke(threadsAccess, { thread: sooner.id }).pipe(withInvocation(bob)))
      assert.isTrue(Exit.isFailure(gone), 'nothing is left after the week')
      const ended = yield* Effect.exit(kernel.invoke(threadsAccess, { thread: later.id }).pipe(withInvocation(bob)))
      assert.isTrue(Exit.isFailure(ended), 'the share ends on its own deadline')
    }).pipe(Effect.provide(database)),
  )

  it.effect('ends the asks still running when the share is changed or removed', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const changed = yield* createThread(kernel, alice)
      const removed = yield* createThread(kernel, alice)
      for (const thread of [changed, removed]) {
        yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read', 'comment'] }).pipe(withInvocation(alice))
        const asked = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
        yield* kernel.invoke(threadsDecide, { request: asked.id, allow: true }).pipe(withInvocation(alice))
      }
      yield* TestClock.setTime(start + day)
      yield* kernel.invoke(threadsShare, { thread: changed.id, with: 'bob', rights: ['read'] }).pipe(withInvocation(alice))
      yield* kernel.invoke(threadsUnshare, { thread: removed.id, with: 'bob' }).pipe(withInvocation(alice))
      const now = yield* kernel.invoke(threadsAccess, { thread: changed.id }).pipe(withInvocation(bob))
      assert.sameMembers([...now.rights], ['read'], 'the share set during the week stands at once, with no edit beside it')
      const none = yield* Effect.exit(kernel.invoke(threadsAccess, { thread: removed.id }).pipe(withInvocation(bob)))
      assert.isTrue(Exit.isFailure(none), 'a removed share takes the ask with it')
      const requests = yield* kernel.invoke(threadsRequests, { thread: removed.id }).pipe(withInvocation(alice))
      assert.deepStrictEqual(
        requests.requests.map(request => [request.status, request.until]),
        [['allowed', start + day]],
        'the ask reads as ending when the share went',
      )

      yield* TestClock.setTime(start + 7 * day + minute)
      const after = yield* kernel.invoke(threadsAccess, { thread: changed.id }).pipe(withInvocation(bob))
      assert.sameMembers([...after.rights], ['read'], 'and after the week')
      assert.deepStrictEqual(
        after.grants.map(grant => [grant.participant, grant.until ?? null]),
        [['bob', null]],
        'with no deadline',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('an hour of steering stays an hour when editing is allowed for a week beside it', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)
      yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read'] }).pipe(withInvocation(alice))
      const steer = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'steer' }).pipe(withInvocation(bob))
      const edit = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: steer.id, allow: true }).pipe(withInvocation(alice))
      yield* kernel.invoke(threadsDecide, { request: edit.id, allow: true }).pipe(withInvocation(alice))
      yield* TestClock.setTime(start + 2 * 60 * minute)
      const later = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))
      assert.sameMembers([...later.rights], ['read', 'edit'], 'two hours later')
    }).pipe(Effect.provide(database)),
  )

  it.effect('a comment share that ends on day 2 is not stretched to the end of an allowed week', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)
      yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read', 'comment'], until: start + 2 * day }).pipe(withInvocation(alice))
      const edit = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: edit.id, allow: true }).pipe(withInvocation(alice))
      yield* TestClock.setTime(start + 3 * day)
      const later = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))
      assert.sameMembers([...later.rights], ['read', 'edit'], 'on day 3')
    }).pipe(Effect.provide(database)),
  )

  it.effect('an allowed steer adds to a standing comment share too, which stands alone after its hour', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)
      yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read', 'comment'] }).pipe(withInvocation(alice))
      const asked = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'steer' }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: asked.id, allow: true }).pipe(withInvocation(alice))
      const during = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))
      assert.includeMembers([...during.rights], ['read', 'comment', 'queue', 'steer'], 'during the hour')
      yield* TestClock.setTime(start + 60 * minute + minute)
      const after = yield* kernel.invoke(threadsAccess, { thread: thread.id }).pipe(withInvocation(bob))
      assert.sameMembers([...after.rights], ['read', 'comment'], 'after the hour')
    }).pipe(Effect.provide(database)),
  )

  it.effect('is refused for someone who already holds queue, and says which ask is left to make', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)
      yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'bob', rights: ['read', 'queue'] }).pipe(withInvocation(alice))

      const refused = yield* Effect.flip(kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob)))
      assert.strictEqual(why(refused), 'invalid')
      assert.include(refused.hint, '--kind steer', 'the next step is the steer ask, the only one left')

      const byCreator = yield* Effect.flip(kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(alice)))
      assert.strictEqual(why(byCreator), 'invalid', 'the creator already edits, so there is nothing to ask for')
    }).pipe(Effect.provide(database)),
  )

  it.effect('asked again while it waits returns the same request and tells the managers once, and the first answer closes it', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel, published, resolved } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)

      const first = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write', note: 'let me fix the board' }).pipe(withInvocation(bob))
      const again = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      assert.strictEqual(again.id, first.id, 'asking again while the ask waits returns that ask')
      assert.lengthOf((yield* kernel.invoke(threadsRequests, { thread: thread.id }).pipe(withInvocation(alice))).requests, 1)

      const sent = yield* Ref.get(published)
      const told = sent.map(copy => (copy.audience._tag === 'Participant' ? copy.audience.participant : copy.audience._tag))
      assert.include(told, 'alice', 'the creator, who may share the thread, is told')
      assert.notInclude(told, 'bob', 'the asker is not told of their own ask')
      assert.strictEqual(new Set(told).size, sent.length, 'each manager is told once, not once per ask')
      for (const copy of sent)
        assert.deepInclude(copy, {
          kind: 'members.edit-request',
          producer: 'members',
          eventId: `members.edit-request:${first.id}:${told[sent.indexOf(copy)]}`,
          dedupeKey: `members.edit-request:${first.id}`,
          expiresAt: start + 7 * day,
        })
      const [notice] = sent
      assert.isDefined(notice, 'the creator is told')
      assert.include(notice.title, 'asks to edit')
      assert.include(notice.body, 'change its shared panels, which its agent can read, and nothing else', 'the decider reads in plain words what Allow gives')
      assert.notInclude(notice.body, 'send messages', 'Allow gives no message to the agents, and the notice does not claim it')
      assert.deepStrictEqual(
        notice.actions.map(action => action.id),
        ['allow', 'refuse'],
        'the notice offers Allow and Refuse',
      )
      assert.notInclude(notice.body, 'let me fix the board', 'the asker’s note never reaches the notice an agent may read')

      yield* kernel.invoke(threadsDecide, { request: first.id, allow: true }).pipe(withInvocation(alice))
      const closed = yield* Ref.get(resolved)
      assert.lengthOf(closed, 1, 'one resolve closes every copy')
      assert.deepInclude(closed[0], {
        kind: 'members.edit-request',
        dedupeKey: `members.edit-request:${first.id}`,
        resolution: 'resolved',
      })
    }).pipe(Effect.provide(database)),
  )

  it.effect('waits a day after a refusal, and an ask nobody answered closes after a week', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const { kernel } = yield* recordingCenter
      const thread = yield* createThread(kernel, alice)

      const first = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      yield* kernel.invoke(threadsDecide, { request: first.id, allow: false }).pipe(withInvocation(alice))
      const tooSoon = yield* Effect.flip(kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob)))
      assert.strictEqual(why(tooSoon), 'conflict')
      assert.include(tooSoon.hint, 'You can ask again from', 'the refusal names when to ask again')

      yield* TestClock.adjust(day)
      const second = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      assert.strictEqual(second.status, 'pending', 'a day after the refusal bob may ask again')

      yield* TestClock.adjust(7 * day)
      const late = yield* Effect.flip(kernel.invoke(threadsDecide, { request: second.id, allow: true }).pipe(withInvocation(alice)))
      assert.strictEqual(why(late), 'expired', 'an ask nobody answered in a week can no longer be allowed')
      const third = yield* kernel.invoke(threadsRequest, { thread: thread.id, kind: 'write' }).pipe(withInvocation(bob))
      assert.notStrictEqual(third.id, second.id, 'after the week a new ask is made, not the closed one returned')
    }).pipe(Effect.provide(database)),
  )
})

describe('an ask allowed before asks were lent beside a share', () => {
  it.effect('lends nothing after the update: what it gave stands only in the share it wrote, until that deadline', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start)
      const hour = 60 * minute
      // Before the update an allowed ask wrote its rights into the grant row; a later unshare or share changed that row
      // and left the ask `allowed` with its time. Here: one share was removed, one shortened to an hour.
      const { removed, kept } = yield* Effect.scoped(
        Effect.gen(function* () {
          const { kernel } = yield* recordingCenter
          const removed = yield* createThread(kernel, alice, 'Removed')
          const kept = yield* createThread(kernel, alice, 'Kept')
          yield* kernel
            .invoke(threadsShare, { thread: kept.id, with: 'bob', rights: ['read', 'queue', 'steer'], until: start + hour })
            .pipe(withInvocation(alice))
          const sql = yield* SqlClient.SqlClient
          for (const [id, thread] of [
            ['mr_removed', removed.id],
            ['mr_kept', kept.id],
          ])
            yield* sql`INSERT INTO members_share_requests (id, thread, kind, minutes, note, created_by, created_at, status, decided_by, decided_at, until)
              VALUES (${id}, ${thread}, 'steer', 1440, NULL, 'bob', ${start}, 'allowed', 'alice', ${start}, ${start + day})`
          yield* sql`ALTER TABLE members_share_requests DROP COLUMN ended_at`
          yield* sql`DELETE FROM _migrations WHERE plugin = 'members' AND id = '004-members-share-request-ended'`

          return { removed, kept }
        }),
      )

      // The update: the same database, booted again with the org it already holds.
      const kernel = yield* makeKernelWithBus([threadsPlugin, makeMembersPlugin({ owners: ['root'] })])
      const gone = yield* Effect.exit(kernel.invoke(threadsAccess, { thread: removed.id }).pipe(withInvocation(bob)))
      assert.isTrue(Exit.isFailure(gone), 'the person the owner removed gets nothing back from the old ask')
      const during = yield* kernel.invoke(threadsAccess, { thread: kept.id }).pipe(withInvocation(bob))
      assert.includeMembers([...during.rights], ['read', 'queue', 'steer'], 'the share the ask wrote stands until its deadline')

      yield* TestClock.setTime(start + hour + minute)
      const after = yield* Effect.exit(kernel.invoke(threadsAccess, { thread: kept.id }).pipe(withInvocation(bob)))
      assert.isTrue(Exit.isFailure(after), 'past the deadline of the share, the old ask lends nothing')
    }).pipe(Effect.provide(database)),
  )
})
