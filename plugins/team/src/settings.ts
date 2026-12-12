import { Schema } from 'effect'

/**
 * The team plugin's configuration (`plugins.builtin.team.config`), schema-only so the runtime and the settings registry
 * read it without loading the plugin. Every field has a default: enabling the team plugin needs nothing else.
 */

/** The setting every layer may carry: installation, project, or one thread. */
export const commitTrailersSetting = 'team.commitTrailers'

/** Turns commit trailers off for one shell, whatever the setting says (`NOTRECODE_NO_TRAILERS=1`). */
export const noTrailersEnv = 'NOTRECODE_NO_TRAILERS'

/** The trailer key a commit carries back to its thread; a Git trailer, so `git interpret-trailers` reads it. */
export const threadTrailerKey = 'Maocode-Thread'

export const TeamOptions = Schema.Struct({
  /**
   * Off means no trailer at all: a commit lands without a link to its thread, as any commit made outside maocode does.
   * NOTRECODE_NO_TRAILERS=1 does the same for one shell without touching the setting.
   */
  commitTrailers: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        'Stamp `Maocode-Thread: mao://<installation key>/thread/<id>` on the commit a workspace snapshot or integrate writes, so a landed commit links back to its thread. Set false — or run with NOTRECODE_NO_TRAILERS=1 — to leave commits untagged.',
      default: true,
    }),
  ),
  feedTimeoutMs: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 100, maximum: 60_000 })).annotate({
      description:
        'How long one teammate may take to answer `team.feed` / `team.sync`, in milliseconds. A teammate that takes longer is listed as a problem instead of holding up the feed; four are asked at once.',
      default: 3_000,
    }),
  ),
})
export type TeamOptions = typeof TeamOptions.Type

/** `NOTRECODE_NO_TRAILERS=1` (or `true`) reads as off; unset, empty or `0` leaves the setting in charge. */
export const noTrailersRequested = (value: string | undefined): boolean => value === '1' || value?.toLowerCase() === 'true'
