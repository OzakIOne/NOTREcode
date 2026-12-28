import { Schema } from 'effect'

const timestamp = Schema.String.check(Schema.makeFilter(value => Number.isFinite(Date.parse(value))))
const message = {
  text: Schema.String,
  source: Schema.Struct({ url: Schema.String.check(Schema.isPattern(/^https:\/\/x\.com\//)) }),
}
const reset = {
  ...message,
  id: Schema.NonEmptyString,
  reset_type: Schema.Literals(['regular', 'banked']),
  announced_at: timestamp,
}
const Scheduled = Schema.Struct({ ...reset, status: Schema.Literal('scheduled'), scheduled_for: timestamp })
type Scheduled = typeof Scheduled.Type
export const Status = Schema.Struct({
  data: Schema.Struct({
    latest_reset: Schema.NullOr(Schema.Struct(reset)),
    scheduled_reset: Schema.NullOr(Scheduled),
    active_watch: Schema.NullOr(
      Schema.Struct({
        ...message,
        level: Schema.Literals(['elevated', 'strong']),
        forecast_window: Schema.String,
        observed_at: timestamp,
        expires_at: timestamp,
        reset_chance_percent: Schema.NullOr(Schema.Int),
      }),
    ),
  }),
})

export class ResetStatus {
  static decode = Schema.decodeUnknownSync(Status)

  static change(previous: Scheduled | null, next: Scheduled | null, now: number) {
    if (next && Date.parse(next.scheduled_for) > now) {
      if (previous?.id !== next.id) return 'announced'
      if (Date.parse(previous.scheduled_for) !== Date.parse(next.scheduled_for)) return 'moved'
    } else if (previous && Date.parse(previous.scheduled_for) <= now) return 'passed'
    return null
  }

  static liftsMaximum(next: Scheduled | null, now: number, hours: number) {
    if (next?.reset_type !== 'regular') return false
    const remaining = Date.parse(next.scheduled_for) - now
    return remaining > 0 && remaining <= hours * 3600000
  }
}
