import { contribute, type EachContribution } from '@notrecode/kernel/contribution'
import type { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect } from 'effect'
import { type AnchorAnswer, type CommentOwner, ownerOf, commentsAnchorAt, commentsAnchorKinds } from './contracts.ts'

/**
 * Declares a kind of thing people can comment on, as data. A plugin that owns such things puts what this returns in its
 * list of contributions and gets comments on them without a comments table of its own: the comment stores the kind, the
 * id and what `resolve` answers. Like `sharePanel`, the declaration does nothing while the comments plugin is off, and
 * works as soon as it is on.
 *
 * - `kind`: what the things are called, such as `card`. One plugin owns a kind; the kernel refuses to load a second owner.
 * - `resolve`: answers where thing `id` is under the requested owner as it reads now, or undefined when it is not there. It runs as the
 *   caller, so a caller who cannot read the thing is refused the same way.
 */
export interface CommentAnchorOptions {
  readonly kind: string
  /** The id of the plugin that declares the kind, which `comments.anchorKinds` lists. */
  readonly plugin: string
  /** What a person calls one thing of the kind. */
  readonly label: string
  /** Whether a new comment of this kind is also pushed into a running agent. Stored only for now; default false. */
  readonly toAgent?: boolean
  /** Together these metadata fields identify one comment per owner and kind. Missing or null fields leave it unkeyed. */
  readonly keyFields?: readonly [string, ...string[]]
  readonly resolve: (owner: CommentOwner, id: string) => Effect.Effect<AnchorAnswer | undefined, unknown, Kernel>
}

/** The contributions that declare a comment anchor kind: put them in the plugin's list. */
export const commentAnchor = (options: CommentAnchorOptions): ReadonlyArray<EachContribution> => {
  const declared = {
    kind: options.kind,
    plugin: options.plugin,
    label: options.label,
    toAgent: options.toAgent === true,
    ...(options.keyFields === undefined ? {} : { keyFields: options.keyFields }),
  }
  return [
    whenLoaded(
      contribute(commentsAnchorKinds).finalize({
        name: `comment-anchor-kind-${options.kind}`,
        map: kinds => Effect.succeed([...kinds, declared]),
      }),
    ),
    whenLoaded(
      contribute(commentsAnchorAt).impl({
        name: `comment-anchor-${options.kind}`,
        match: { keys: [options.kind] },
        // A refused or failed read is the same as a thing that is not there: the comment is refused as unknown.
        run: input =>
          options.resolve(ownerOf(input), input.id).pipe(
            Effect.orElseSucceed(() => undefined),
            Effect.map(answer => answer ?? null),
          ),
      }),
    ),
  ]
}
