/**
 * The note a gate's verdict adds when the test map stopped growing (one-landing-path P16): no sha, a sha the clone lacks,
 * or more than the stale count of commits behind origin/main while no run was folded into it for a day. The sha alone
 * says nothing: it stays the commit of the oldest rows, and every gate and main-check run adds its own.
 */

const dayMs = 86_400_000

const shaColumns = 12

export const LanderMapAge = {
  note: (input: {
    readonly recorded: string | undefined
    readonly inClone: boolean
    readonly behind: number | undefined
    readonly stale: number
    readonly date: string
    /** Milliseconds since a run was last folded into the map; undefined when none was. */
    readonly foldedAgo: number | undefined
  }) => {
    if (input.recorded === undefined || input.recorded === '') return '; test map has no sha: every unit file is unrecorded'
    const sha = input.recorded.slice(0, shaColumns)
    if (!input.inClone) return `; test map sha ${sha} is not in this clone`
    if (input.behind === undefined || input.behind <= input.stale || (input.foldedAgo ?? dayMs) < dayMs) return ''

    return `; test map ${input.behind} commits behind main (${sha}, ${input.date}) and no run was added to it for a day`
  },
}
