import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { ApprovalPolicy } from './config.ts'

/**
 * Who may do what on one thread: the answer of `threads.access`, and the refusal every members operation shares. The page
 * asks it when it starts (`web-client/persisted-pages.ts`), and a module a page starts with loads whole, with what later
 * screens use of it. So it is a file of its own: the organizations, members and rules of `contracts.ts` load with the
 * screens that show them (`apps/web/test/bundle-budget.test.ts`).
 */

/**
 * What a participant may do on one thread. `comment` adds, resolves and edits (its own) people-only comments
 * (`comments.add`, `comments.resolve`, `comments.edit`); `edit` changes the thread's shared panels and boards, and
 * nothing else; `queue` sends messages, and holding it also edits; `steer` runs, steers and stops agents; `manage` renames, archives and shares.
 */
export const Right = Schema.Literals(['read', 'comment', 'edit', 'queue', 'steer', 'approve', 'manage'])
export type Right = typeof Right.Type
export const rights: ReadonlyArray<Right> = ['read', 'comment', 'edit', 'queue', 'steer', 'approve', 'manage']

export const OrgId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/))

export const Visibility = Schema.Literals(['shared', 'private'])
export type Visibility = typeof Visibility.Type

export const Millis = Schema.Int

export const ThreadGrant = Schema.Struct({
  participant: Schema.String,
  rights: Schema.Array(Right),
  grantedBy: Schema.String,
  at: Millis,
  /** When the grant stops standing (ms epoch). Absent or `null`: it stands until it is removed. */
  until: Schema.optionalKey(Schema.NullOr(Millis)),
  /** `project-rule`: added once, when the thread was created in a project with a rule (`orgs.rules.set`); absent: given by a person. */
  via: Schema.optionalKey(Schema.Literal('project-rule')),
  /**
   * What each allowed ask still running lends beside the share, until its own time; `rights` above already holds it.
   * Read only: `until` stays the share's own end, and a share written again carries none of it.
   */
  lent: Schema.optionalKey(Schema.Array(Schema.Struct({ rights: Schema.Array(Right), until: Millis }))),
})
export type ThreadGrant = typeof ThreadGrant.Type

/** Where one entry of a thread's access comes from (D72). */
const AccessSource = Schema.Literals(['owner', 'grant', 'invitation', 'organization', 'project-rule'])

export const AccessEntry = Schema.Struct({
  /** A participant id, an invitation's `guest:<id>:*` pattern, or `org:<id>` for every member of an organization. */
  subject: Schema.String,
  rights: Schema.Array(Right),
  source: AccessSource,
  /** The organization an `organization` or `project-rule` entry reaches. */
  org: Schema.optionalKey(OrgId),
  /** That organization's name. */
  name: Schema.optionalKey(Schema.String),
})
export type AccessEntry = typeof AccessEntry.Type

// Declared beside the config that names it (`./config.ts`), so the catalog reads the members settings without
// evaluating these contracts: a solo boot loads no members module past its declaration (M55).
export { ApprovalPolicy, defaultApprovalPolicy } from './config.ts'

export const ThreadAccess = Schema.Struct({
  thread: Schema.String,
  org: Schema.NullOr(OrgId),
  visibility: Visibility,
  /** Who must approve an agent's change in a turn another person started. */
  approvals: ApprovalPolicy,
  createdBy: Schema.NullOr(Schema.String),
  grants: Schema.Array(ThreadGrant),
  /** What the caller may do on this thread now. */
  rights: Schema.Array(Right),
  /** False while no organization exists: everyone may do everything, as before membership existed. */
  enforced: Schema.Boolean,
  /** Who has access and where it comes from: the owner, a direct grant, an invitation, the organization, a project rule. */
  entries: Schema.optionalKey(Schema.Array(AccessEntry)),
  /** Someone chose Keep private: the project rules of its project are not applied to it again. */
  keptPrivate: Schema.optionalKey(Schema.Boolean),
  /**
   * Whether the caller may share this thread now: `threads.share` and every operation decided like it (the creator rule,
   * e.g. `chatBridge.guests`). Narrower than `manage` in `rights`, which a member's role carries through renaming or
   * archiving though it shares only the threads it created, so a control that shares is offered only where it works.
   */
  mayShare: Schema.optionalKey(Schema.Boolean),
})
export type ThreadAccess = typeof ThreadAccess.Type

/** One refusal type with its recovery path. */
export class MembersFailure extends Schema.TaggedError<MembersFailure>()('MembersFailure', {
  reason: Schema.Literals(['storage', 'not-found', 'forbidden', 'last-owner', 'conflict', 'expired', 'invalid']),
  message: Schema.String,
  hint: Schema.String,
}) {}

export const thread = Schema.NonEmptyString.annotate({ description: 'The thread id.' })

export const threadsAccess = defineOperation({
  id: 'threads.access',
  kind: 'query',
  exposure: ['default', 'guest'],
  description: "Who may do what on a thread: shared or private, its explicit grants, and the caller's own rights. Readers of the thread only.",
  input: Schema.Struct({ thread }),
  output: ThreadAccess,
  error: MembersFailure,
})

export const threadsRuleShared = defineOperation({
  id: 'threads.ruleShared',
  kind: 'query',
  exposure: ['default'],
  description: 'The threads the caller reads that a project rule shares with a team, with the names of those teams. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Struct({ thread: Schema.String, teams: Schema.Array(Schema.String) })),
  error: MembersFailure,
})
