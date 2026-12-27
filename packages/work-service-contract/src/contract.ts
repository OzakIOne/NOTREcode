import { Schema } from 'effect'

/**
 * What a shared work service and its clients say to each other (plans/work/workstream-backends.md). The service holds
 * only text that is public already: a title and a text per item. It takes no free text from a contributor: a hand-in is
 * the number of a pull request in the workspace's own repository. Only `effect` is imported: a Worker bundles this file.
 */

/** Sent with every request; the service refuses any other one, so an old client never half-works. */
export const protocolVersion = '1'
export const protocolHeader = 'work-protocol'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

/** The id of a work item, as the work files write it after `^`. */
const ItemId = Schema.String.check(Schema.isPattern(/^[0-9a-hjkmnp-tv-z]{8}$/u))
/** A person as the maintainer names them: a code-host login, so it carries no sentence. */
const PersonName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,38}$/u))
const OperationId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9-]{8,64}$/u))
const Role = Schema.Literals(['maintainer', 'contributor'])

const Item = Schema.Struct({
  id: ItemId,
  title: Schema.NonEmptyString.check(Schema.isMaxLength(300)),
  text: Schema.String.check(Schema.isMaxLength(8_000)),
})

/** Names one claim: the service's epoch (random, new after a restore) and the item's growing claim number. */
const claimKey = { item: ItemId, epoch: Schema.String, number: Positive }

const Publish = Schema.TaggedStruct('Publish', {
  replaces: Count.annotate({ description: 'The list version this one was built on; refused when the service has a newer one.' }),
  items: Schema.Array(Item).check(Schema.isMaxLength(2_000)),
})
/** Apart from the texts, so a work file nobody can read never keeps a finished item open. */
const PublishDone = Schema.TaggedStruct('PublishDone', { replaces: Count, ids: Schema.Array(ItemId).check(Schema.isMaxLength(20_000)) })
const Take = Schema.TaggedStruct('Take', {
  item: ItemId,
  operation: OperationId.annotate({ description: 'Made once per attempt: sending it again answers the same claim, never a second one.' }),
})
const Extend = Schema.TaggedStruct('Extend', claimKey)
const GiveBack = Schema.TaggedStruct('GiveBack', claimKey)
const HandIn = Schema.TaggedStruct('HandIn', { ...claimKey, pullRequest: Positive })
const Invite = Schema.TaggedStruct('Invite', { name: PersonName, role: Role })
const Join = Schema.TaggedStruct('Join', { invitation: Schema.NonEmptyString.check(Schema.isMaxLength(200)) })
const Remove = Schema.TaggedStruct('Remove', { name: PersonName })

export const WorkCommand = Schema.Union([Publish, PublishDone, Take, Extend, GiveBack, HandIn, Invite, Join, Remove])
export type WorkCommand = typeof WorkCommand.Type

/** `endsAt` is absolute, so a reader whose list did not change still sees a claim end. */
const Claim = Schema.Struct({
  number: Positive,
  holder: PersonName,
  state: Schema.Literals(['taken', 'handed-in']),
  endsAt: Schema.Int,
})
export type Claim = typeof Claim.Type

const ListedItem = Schema.Struct({
  ...Item.fields,
  done: Schema.Boolean,
  claim: Schema.NullOr(Claim),
  /** The last pull request anyone handed in for it, also after that claim ended. */
  pullRequest: Schema.NullOr(Positive),
})
export type ListedItem = typeof ListedItem.Type

const Refused = Schema.TaggedStruct('Refused', {
  reason: Schema.Literals(['not-listed', 'done', 'claim-ended', 'last-maintainer', 'not-a-member', 'other-role']),
})
const Held = Schema.TaggedStruct('Held', { claim: Claim })
const Granted = Schema.TaggedStruct('Granted', { epoch: Schema.String, claim: Claim })
const Published = Schema.TaggedStruct('Published', { version: Count })
const Moved = Schema.TaggedStruct('Moved', { version: Count })
const PublishResult = Schema.Union([Published, Moved])
const HolderResult = Schema.Union([Granted, Refused])

/** The answer each command gets. */
export const results = {
  Publish: PublishResult,
  PublishDone: PublishResult,
  Take: Schema.Union([Granted, Held, Refused]),
  Extend: HolderResult,
  HandIn: HolderResult,
  GiveBack: Schema.Union([Schema.TaggedStruct('GivenBack', {}), Refused]),
  Invite: Schema.Union([Schema.TaggedStruct('Invited', { invitation: Schema.String, endsAt: Schema.Int }), Refused]),
  Join: Schema.TaggedStruct('Joined', { token: Schema.String, name: PersonName, role: Role }),
  Remove: Schema.Union([Schema.TaggedStruct('Removed', { claimsEnded: Count }), Refused]),
} as const satisfies Record<WorkCommand['_tag'], Schema.Top>
export type WorkResults = { readonly [K in keyof typeof results]: (typeof results)[K]['Type'] }

export const ListAnswer = Schema.Union([
  /** Nothing changed since `tag`; a claim may still have ended by its own `endsAt`. */
  Schema.TaggedStruct('Unchanged', {}),
  Schema.TaggedStruct('List', {
    /** Send it back as `since`: any change of an item, a claim or the epoch gives another one. */
    tag: Schema.String,
    /** What the next `Publish` replaces: it moves only when the texts or the finished ids change. */
    version: Count,
    epoch: Schema.String,
    /** The service's clock, for a reader whose own clock is off. */
    now: Schema.Int,
    items: Schema.Array(ListedItem),
  }),
])
