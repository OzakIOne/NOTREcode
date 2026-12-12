import { Option } from 'effect'

/**
 * The checker count `node --run typecheck` asks tsrs for. In fast mode tsrs takes one checker per core (up to 32), and
 * every checker duplicates type-checker state: on this 10-core Mac the whole-repository run peaks at 2.18 GiB with the
 * ten checkers tsrs picks, while four peak at 1.51 GiB for 0.24 s more wall time. A 16 GiB Linux box running several of
 * those at once ran out of memory and took the rest of the machine with it, so four is the default. tsrs never starts
 * more checkers than a project has files, so a smaller machine is bounded by the count it can use anyway.
 *
 * `NOTRECODE_TYPECHECK_CHECKERS` overrides it (1 to 32, what tsrs accepts); a value tsrs would reject is reported rather
 * than silently replaced by the default.
 */
export const defaultCheckerCount = 4

/** The checker count `NOTRECODE_TYPECHECK_CHECKERS` asks for, or `None` when it is not a count tsrs accepts. */
export const checkersOverride = (raw: string | undefined): Option.Option<number> => {
  if (raw === undefined || raw.trim() === '') return Option.none()
  if (!/^\d+$/u.test(raw.trim())) return Option.none()
  const value = Number(raw.trim())
  return value >= 1 && value <= 32 ? Option.some(value) : Option.none()
}
