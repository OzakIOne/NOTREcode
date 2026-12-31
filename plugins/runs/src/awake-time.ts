/**
 * How long this process could really watch: time the machine slept does not count as quiet. A sleeping laptop wakes for
 * some seconds every quarter of an hour, so wall time alone fails every run in flight at the first of those wakes.
 *
 * No clock tells a sleep: Node's monotonic clock goes on while a Mac sleeps. Timers do: a sample that is due every
 * `sampleMillis` or more and comes much later was held back by a sleep (or a stopped process), and that gap is left out.
 */
import { Clock, Duration, Effect } from 'effect'

/** The shortest time between two samples. */
const sampleMillis = 10_000

interface Gap {
  readonly from: number
  readonly to: number
}

/**
 * Starts sampling in the current scope. `before(millis)` is the moment since which the machine was awake for `millis`:
 * now minus `millis`, moved back by the sleeps in between. What was before the start counts as awake. `longest` is the
 * longest `millis` asked for: older gaps are forgotten. `poll` is how often the caller looks: three samples in that time
 * are enough, so a caller that looks once a day does not wake the process every 10 s.
 */
const make = Effect.fnUntraced(function* (options: { readonly longest: number; readonly poll: number }) {
  const every = Math.max(sampleMillis, options.poll / 3)
  let last = yield* Clock.currentTimeMillis
  let gaps: ReadonlyArray<Gap> = []

  const awakeSince = (now: number, millis: number) => {
    let end = now
    let left = millis
    for (const gap of gaps.toReversed()) {
      const awake = end - gap.to
      if (awake >= left) break
      left -= awake
      end = gap.from
    }

    return end - left
  }

  // Every reader samples too: after a sleep the reader's timer may fire before the sampler's.
  const sample = Effect.map(Clock.currentTimeMillis, now => {
    if (now - last > 2 * every) {
      gaps = [...gaps, { from: last + every, to: now }]
      const oldest = awakeSince(now, options.longest)
      gaps = gaps.filter(gap => gap.to > oldest)
    }
    last = now

    return now
  })
  yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sleep(Duration.millis(every)), sample)))

  return { before: (millis: number) => Effect.map(sample, now => awakeSince(now, millis)) }
})

/** The time this process was awake, for the watchdogs that end a quiet run. */
export class AwakeTime {
  static readonly make = make
}
