import { contributionPoint } from '@notrecode/runtime-contracts/contributions'
import { commentsAdd, commentsAnchorAt, commentsEdit, commentsList, commentsResolve, commentsWatch } from './contracts.ts'

/**
 * Which of this plugin's operations carry an owner (plan 37 C7): a comment belongs to a thread, to a project or to the
 * installation (C2), so members reads each of these calls for the owner it names instead of a thread. Declared beside the
 * operations they describe, and offered to members' `members.owner-targets` point, so the guards that enforce the owner's
 * rights name none of them. The point is keyed by its id: this package imports no members code.
 */
export const commentOwnerTarget = {
  /** Every operation whose input is `ownerFields`: a thread, a project, or neither for the installation's. */
  operations: [commentsList.id, commentsWatch.id, commentsAdd.id, commentsResolve.id, commentsEdit.id, commentsAnchorAt.id],
  list: commentsList.id,
  add: commentsAdd.id,
  watch: commentsWatch.id,
} as const

/** What this package offers to members' point (`./builtin.ts`): its built-in entry carries it whether the entry is on or off. */
export const commentOwnerTargetOffer = contributionPoint('members.owner-targets').offer(commentOwnerTarget)
