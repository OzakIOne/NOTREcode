import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { commentsPlugin } from '@notrecode/comments'
import { commentOwnerTarget } from '@notrecode/comments/owner-targets'
import { withInvocation } from '@notrecode/kernel/invocation'
import { threadsPlugin } from '@notrecode/threads'
import { Effect } from 'effect'
import { membersAdd, orgsCreate, type Right, rights, threadsAccess } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { type DecideOptions, defaultOperationRights, emptySnapshot, Policy, type Snapshot } from '../src/policy.ts'
import { bob, createThread, database, root } from './harness.ts'

const thread = { id: 't1', project: null, createdBy: 'ana' }

/** Every guarded operation, grouped by the right it needs: one family per right. */
const families = rights.map(right => ({
  right,
  operations: Object.entries(defaultOperationRights)
    .filter(([, needed]) => needed === right)
    .map(([operation]) => operation),
}))

/** The rights a commenter holds, whichever way it became one (D5: between viewer and member). */
const commenterRights: ReadonlyArray<Right> = ['read', 'comment']

const orgCommenter: Snapshot = {
  ...emptySnapshot,
  orgs: [{ id: 'acme', name: 'Acme', isDefault: true, createdBy: 'root', createdAt: 0 }],
  memberships: [
    { org: 'acme', participant: 'ana', name: null, source: 'token', role: 'owner', project: null, reportsTo: null, addedBy: 'root', addedAt: 0 },
    { org: 'acme', participant: 'cleo', name: null, source: 'token', role: 'commenter', project: null, reportsTo: null, addedBy: 'root', addedAt: 0 },
  ],
}

const guestCommenter: Snapshot = {
  ...emptySnapshot,
  threads: new Map([['t1', { visibility: 'shared', grants: [{ participant: 'guest:inv_c:*', rights: [...commenterRights], grantedBy: 'root', at: 0 }] }]]),
}

const base = (snapshot: Snapshot, subject: string): Omit<DecideOptions, 'operation' | 'right'> => ({
  snapshot,
  subject,
  installationOwners: new Set(['root']),
  thread,
  project: null,
  defaultVisibility: 'shared',
})

describe('the commenter (multiplayer M8, D5)', () => {
  it('an organization commenter and an invitation commenter read and comment, and are refused every operation of the queue, steer, approve and manage families', () => {
    for (const options of [base(orgCommenter, 'cleo'), base(guestCommenter, 'guest:inv_c:1')]) {
      for (const family of families) {
        const expected = commenterRights.includes(family.right)
        for (const operation of family.operations) {
          assert.strictEqual(
            Policy.decide({ ...options, operation, right: family.right }).allowed,
            expected,
            `${options.subject}: ${operation} (${family.right}) ${expected ? 'allowed' : 'refused'}`,
          )
        }
      }
      assert.deepStrictEqual(Policy.threadRights({ ...options, thread }), commenterRights, options.subject)
    }
  })

  it.effect('`commenter` is a built-in role: added to an organization, threads.access reads exactly read and comment', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, commentsPlugin(), makeMembersPlugin({ owners: ['root'], ownerTargets: [commentOwnerTarget] })])
      yield* kernel.invoke(orgsCreate, { id: 'acme' }).pipe(withInvocation(root))
      yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'commenter' }).pipe(withInvocation(root))
      const created = yield* createThread(kernel, root, 'Review')
      const access = yield* kernel.invoke(threadsAccess, { thread: created.id }).pipe(withInvocation(bob))
      assert.deepStrictEqual(access.rights, commenterRights)
    }).pipe(Effect.provide(database)),
  )
})
