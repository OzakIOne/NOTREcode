import type { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, type Scope } from 'effect'
import { ResetNotice } from './notice.ts'
import type { Look } from './rule.ts'
import type { makeSaved, ResetSession } from './saved.ts'

/** An account of this machine as NOTREcode holds it: nothing here asks Codex. */
export interface LocalAccount extends Pick<Look, 'limit' | 'refusedUntil' | 'week'> {
  readonly name: string
  readonly directory: string
  readonly lift: Effect.Effect<void, unknown>
}

/** One minute's pass over the accounts whose switch is on. `open` starts Codex, and only the store decides whether it is needed. */
export const sweep = (
  store: Effect.Success<typeof makeSaved>,
  from: {
    readonly profile: (account: string) => Effect.Effect<LocalAccount | null, unknown>
    readonly news: Effect.Effect<Look['news'], unknown>
    readonly open: (directory: string) => Effect.Effect<ResetSession, unknown, Scope.Scope>
    readonly tell: (notice: Effect.Effect<unknown, unknown, Kernel>) => Effect.Effect<void>
  },
) => {
  const check = Effect.fn(function* (rule: Effect.Success<typeof store.automatic>[number]) {
    const local = yield* from.profile(rule.account)
    if (!local) return
    const { limit, refusedUntil, week } = local
    const { used, dropped } = yield* store.check(rule, from.open(local.directory), { limit, refusedUntil, week, news: yield* from.news })
    if (used) yield* from.tell(ResetNotice.used(local.name, used.why, used.left))
    // Codex can still report the old week right after a use, so the refusal is lifted again once the drop shows.
    if (used || dropped) yield* local.lift
  })

  return store.automatic.pipe(
    Effect.flatMap(Effect.forEach(rule => check(rule).pipe(Effect.scoped, Effect.timeout('25 seconds'), Effect.ignore), { discard: true, concurrency: 4 })),
    Effect.andThen(store.unresolved),
    Effect.flatMap(
      Effect.forEach(row => Effect.flatMap(from.profile(row.account), local => from.tell(ResetNotice.unresolved(local?.name ?? row.account, row.at))), {
        discard: true,
      }),
    ),
    Effect.ignore,
  )
}
