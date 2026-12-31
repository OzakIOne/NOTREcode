import { Clock, Effect, Option } from 'effect'
import { digest } from './inputs.ts'
import { type Entry, type Store, Stores } from './store.ts'

/**
 * A red on main ends what the stores serve for that test file. A pass is keyed by what its run was seen to depend on, so
 * an input no trace saw can leave a wrong one; a red of the run on main after a push says so. The void is unsigned: it can
 * only make a gate run a file, so writing one gains nothing.
 */

/** A test that reads the date is a pass about that day: past this age every file runs again, whatever its inputs. */
const passLifeMillis = 3 * 24 * 60 * 60 * 1000
/** The void and the pass it ends may carry two hosts' clocks: only a pass newer by more than this outlives the void. */
const clockMarginMillis = 5 * 60 * 1000
/** No digest starts with these letters, so the voids share one folder of the store and its owner can clear the old ones. */
const folder = 'vo'

const keyOf = (file: string) => Effect.map(digest(['vitest void v1', file]), hash => `${folder}id-${hash}`)

/** One file's void as a store keeps it. `ok` is false, so no lookup takes it for a pass. */
const entryOf = Effect.fn('cache void entry')(function* (input: { readonly file: string; readonly at: number }) {
  return {
    version: 1,
    key: yield* keyOf(input.file),
    task: `vitest-void ${input.file}`,
    ok: false,
    millis: 0,
    at: new Date(input.at).toISOString(),
    log: '',
  } satisfies Entry
})

/** Whether a pass from `at` (ISO) is still worth serving: young enough, and clearly newer than this host's void of the file. */
const servable = Effect.fn('cache void servable')(function* (input: { readonly stores: ReadonlyArray<Store>; readonly file: string }) {
  const now = yield* Clock.currentTimeMillis
  const key = yield* keyOf(input.file)
  const found = yield* Effect.forEach(
    input.stores.filter(store => store.local),
    store => store.get(key),
  )
  const voids = found.flatMap(Option.toArray).map(entry => Date.parse(entry.at))

  return (at: string) => {
    const passed = Date.parse(at)
    return now - passed <= passLifeMillis && voids.every(voided => passed > voided + clockMarginMillis)
  }
})

/** Past this age a void has nothing left to end: every pass it covers is over its own life. */
const spent = (input: { readonly at: number; readonly now: number }) => input.now - input.at > passLifeMillis + clockMarginMillis

const pathOf = (entry: Entry) => Stores.localPath(entry.key)

export const Voids = { entryOf, servable, spent, pathOf, folder } as const
