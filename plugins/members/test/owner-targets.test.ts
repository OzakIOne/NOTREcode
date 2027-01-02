import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, Schema, Stream } from 'effect'
import { type Right, membersAdd, orgsCreate, orgsProjectsAdd, orgsRolesSet } from '../src/contracts.ts'
import { type OwnerTarget } from '../src/owner-targets.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { defaultOperationRights } from '../src/policy.ts'
import { database, root } from './harness.ts'

const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })
const member = as('designer')
const viewer = as('vic')
const stranger = as('stranger')
const project = 'design'

/**
 * A plugin of its own whose operations carry an owner, as the comments plugin's do: one thread, one project or the
 * installation, and a list whose answer says whether the caller may add to it.
 */
const ownerFields = {
  thread: Schema.optionalKey(Schema.NonEmptyString),
  project: Schema.optionalKey(Schema.NonEmptyString),
  installation: Schema.optionalKey(Schema.Literal(true)),
}
/** What a list answers, and what the guard narrows for an owner that is not a thread (the comments plugin's shape). */
const Notes = Schema.Struct({
  notes: Schema.Array(Schema.String),
  canComment: Schema.Boolean,
  editable: Schema.Array(Schema.String),
})
const notesList = defineOperation({ id: 'notes.list', kind: 'query', input: Schema.Struct(ownerFields), output: Notes })
const notesAdd = defineOperation({
  id: 'notes.add',
  kind: 'mutation',
  input: Schema.Struct({ ...ownerFields, text: Schema.NonEmptyString }),
  output: Schema.Struct({ text: Schema.String }),
})
const notesWatch = defineOperation({ id: 'notes.watch', kind: 'subscription', input: Schema.Struct(ownerFields), output: Notes })

const notes = definePlugin({
  id: 'notes-test',
  version: '0.1.0',
  operations: [notesList, notesAdd, notesWatch],
  setup: Effect.succeed([
    contribute(notesList).impl({ name: 'test', run: () => Effect.succeed({ notes: ['a note'], canComment: true, editable: [] }) }),
    contribute(notesAdd).impl({ name: 'test', run: input => Effect.succeed({ text: input.text }) }),
    contribute(notesWatch).impl({ name: 'test', run: () => Stream.make({ notes: ['a note'], canComment: true, editable: [] }) }),
  ]),
})

/** What the plugin declares, as the comments plugin declares its own: no operation id of it appears in members. */
const declared: OwnerTarget = {
  operations: [notesList.id, notesWatch.id, notesAdd.id],
  list: notesList.id,
  add: notesAdd.id,
  watch: notesWatch.id,
}

const operationRights = {
  ...defaultOperationRights,
  'notes.list': 'read',
  'notes.add': 'comment',
  'notes.watch': 'read',
} satisfies Readonly<Record<string, Right>>

/**
 * A writer and a reader of a project, through the two roles this plugin's operations are named in: members decides a role
 * on the operation patterns it holds (`orgs.roles.set`), and the ids here are the test plugin's own.
 */
const setUp = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([threadsPlugin, notes, makeMembersPlugin({ owners: ['root'], operationRights, ownerTargets: [declared] })])
  yield* kernel.invoke(orgsCreate, { id: 'studio' }).pipe(withInvocation(root))
  yield* kernel.invoke(orgsProjectsAdd, { org: 'studio', project }).pipe(withInvocation(root))
  yield* kernel.invoke(orgsRolesSet, { org: 'studio', name: 'noter', operations: ['notes.*'] }).pipe(withInvocation(root))
  yield* kernel.invoke(orgsRolesSet, { org: 'studio', name: 'reader', operations: ['notes.list', 'notes.watch'] }).pipe(withInvocation(root))
  yield* kernel.invoke(membersAdd, { org: 'studio', participant: member.participant.id, project, role: 'noter' }).pipe(withInvocation(root))
  yield* kernel.invoke(membersAdd, { org: 'studio', participant: viewer.participant.id, project, role: 'reader' }).pipe(withInvocation(root))

  return kernel
})

describe('an owner target a plugin declares (plan 37 C7)', () => {
  it.effect('guards the operations it names by their owner, and reads its add role for the controls a list answers', () =>
    Effect.gen(function* () {
      const kernel = yield* setUp

      // A project's own: decided on the project, exactly as a thread's would be decided on the thread.
      const added = yield* kernel.invoke(notesAdd, { project, text: 'move it left' }).pipe(withInvocation(member))
      assert.strictEqual(added.text, 'move it left')
      const refused = yield* Effect.flip(kernel.invoke(notesAdd, { project, text: 'me too' }).pipe(withInvocation(viewer)))
      assert.strictEqual(refused._tag, 'OperationDenied', 'a viewer never comments')
      const outside = yield* Effect.flip(kernel.invoke(notesAdd, { project, text: 'mine' }).pipe(withInvocation(stranger)))
      assert.strictEqual(outside._tag, 'OperationDenied', 'a stranger never reaches a project it is not in')
      // Neither a thread nor a project is the installation's, which its owners alone reach.
      const owned = yield* Effect.flip(kernel.invoke(notesAdd, { installation: true, text: 'news' }).pipe(withInvocation(member)))
      assert.strictEqual(owned._tag, 'OperationDenied', 'installation-owned notes belong to its owners')

      // The list's controls follow the declared `add`: what a viewer may not add to, it reads without Comment.
      const mine = yield* kernel.invoke(notesList, { project }).pipe(withInvocation(member))
      assert.isTrue(mine.canComment)
      const seen = yield* kernel.invoke(notesList, { project }).pipe(withInvocation(viewer))
      assert.isFalse(seen.canComment, 'the declared add decides whether the page offers Comment')
      assert.deepStrictEqual(seen.editable, [])

      // A watch over a project is filtered element by element, and narrowed the same way.
      const watched = yield* kernel.stream(notesWatch, { project }).pipe(Stream.runCollect, withInvocation(member))
      assert.deepStrictEqual(
        Array.from(watched).map(row => row.canComment),
        [true],
      )
      const quiet = yield* kernel.stream(notesWatch, { project }).pipe(Stream.runCollect, withInvocation(viewer))
      assert.deepStrictEqual(
        Array.from(quiet).map(row => row.canComment),
        [false],
      )
      // A stranger's watch never opens: the same guard refuses it before the first element.
      const closed = yield* Effect.flip(kernel.stream(notesWatch, { project }).pipe(Stream.runCollect, withInvocation(stranger)))
      assert.strictEqual(closed._tag, 'OperationDenied')
    }).pipe(Effect.provide(database)),
  )
})
