import { Verdict } from '@notrecode/kernel/contribution'
import { callerRootedAtOwner } from '@notrecode/kernel/invocation'
import type { Kernel } from '@notrecode/kernel/kernel-service'
import { PersonGate, type PersonGateStep } from '@notrecode/runtime-contracts/person-only'
import { Effect } from 'effect'

/** The switches that let an account cost more than its plan, as a call that adds or updates an account names them. */
interface SpendingSwitches {
  readonly useFullyBeforeAnnouncedReset?: boolean
  readonly maximumWindow?: string
  readonly maximumPercent?: number
  readonly clearMaximum?: boolean
  readonly allowExtraUsage?: boolean | undefined
  readonly spendCredit?: boolean | undefined
}

/** The refusal is a command the owner copies, so only a plain account name is ever put in it. */
const named = (account: string | undefined) => (account !== undefined && /^[\w.:@-]+$/u.test(account) ? account : '<account>')

const extraFlags = (switches: SpendingSwitches) => [
  ...(switches.allowExtraUsage === true ? ['--allow-extra-usage'] : []),
  ...(switches.spendCredit === true ? ['--spend-credit'] : []),
]

/** Use fully before an announced reset: a person's step inside the plan, so full access may take it too. */
const useFullyStep = (operation: string): PersonGateStep => ({
  operation,
  step: 'turn Use fully before an announced reset on or off in AI accounts',
  undo: 'set it back the same way in AI accounts',
})

/** A maximum for one window: a person's step inside the plan, so full access may take it too. */
const maximumStep = (operation: string, account: string | undefined, window: string): PersonGateStep => ({
  operation,
  step: `change the ${window} maximum for ${named(account)} in AI accounts`,
  undo: `set the ${window} maximum back to what it was in AI accounts`,
})

/** Spending beyond a plan: a money step, which full access never takes for the owner's agent. */
const moneyStep = (operation: string, account: string | undefined, flags: ReadonlyArray<string>): PersonGateStep => ({
  operation,
  step: `run \`notre accounts update ${named(account)} ${flags.join(' ')}\``,
  undo: `run \`notre accounts update ${named(account)}\` without the switch`,
  stays: 'money',
})

/** Whether threads may use a lane: a money step, off as well as on, so full access never flips it. */
const vibeStep = (operation: string, account: string, runVibe: boolean): PersonGateStep => {
  const flag = runVibe ? '--run-vibe' : '--no-run-vibe'
  return {
    operation,
    step: `run \`notre accounts update ${named(account)} ${flag}\``,
    undo: `run \`notre accounts update ${named(account)}\` with the other Vibe switch`,
    stays: 'money',
  }
}

/**
 * Switching on spending beyond a plan is the owner's own decision: a person at their own credential, acting for nobody.
 * An agent, its shell, a trigger or a plan is refused even when the owner started it, and so is a granted token, whatever
 * its grant names: an agent could mint one. Switching off, and every other field, stays open to whoever may make the call.
 * Each switch is one step of the person gate (`PersonGate`): a person takes it, and the owner's agent in full access only
 * the steps inside the plan; `spendingTell` tells the owner after the call succeeded.
 */
const spendingIsForAPerson = (
  operation: string,
  account: string | undefined,
  switches: SpendingSwitches,
  before?: number,
): Effect.Effect<Verdict, never, Kernel> => {
  if (switches.useFullyBeforeAnnouncedReset !== undefined) {
    return Effect.map(Effect.all([PersonGate.allows(useFullyStep(operation)), callerRootedAtOwner]), ([person, owner]) =>
      person && owner ? Verdict.allow : Verdict.deny('Only the owner can change Use fully before an announced reset in AI accounts.'),
    )
  }
  const flags = extraFlags(switches)
  if (switches.maximumWindow !== undefined && flags.length === 0) {
    const window = switches.maximumWindow
    const after = switches.clearMaximum ? 'No maximum' : `Up to ${switches.maximumPercent}%`
    if (Object.keys(switches).some(key => !['account', 'maximumWindow', 'maximumPercent', 'clearMaximum'].includes(key)))
      return Effect.succeed(Verdict.deny('Request the maximum separately from other account edits.'))
    return Effect.map(Effect.all([PersonGate.allows(maximumStep(operation, account, window)), callerRootedAtOwner]), ([person, owner]) =>
      person && owner
        ? Verdict.allow
        : Verdict.ask(`Change the ${window} maximum for ${named(account)}?`, {
            title: `Change the maximum for ${named(account)}`,
            target: `accounts:${account}:${window}`,
            stamp: JSON.stringify([switches, before]),
            rows: [{ label: window, now: before === undefined ? 'No maximum' : `Up to ${before}%`, after }],
            notes: ['Work already running can go slightly past the maximum.'],
          }),
    )
  }
  if (flags.length === 0) return Effect.succeed(Verdict.allow)

  return Effect.map(Effect.all([PersonGate.allows(moneyStep(operation, account, flags)), callerRootedAtOwner]), ([person, owner]) =>
    person && owner
      ? Verdict.allow
      : Verdict.deny(
          `only the owner may enable spending beyond a plan, in person: ask them to run \`notre accounts update ${named(account)} ${flags.join(' ')}\`. Anything else in this call works without that switch`,
        ),
  )
}

/** Tells the owner after a call that set these switches succeeded for their agent in full access (`PersonGate.tell`). */
const spendingTell = (operation: string, account: string | undefined, switches: SpendingSwitches) => {
  if (switches.useFullyBeforeAnnouncedReset !== undefined) return PersonGate.tell(useFullyStep(operation))
  const flags = extraFlags(switches)
  if (switches.maximumWindow !== undefined && flags.length === 0) return PersonGate.tell(maximumStep(operation, account, switches.maximumWindow))
  if (flags.length > 0) return PersonGate.tell(moneyStep(operation, account, flags))

  return Effect.void
}

/** Whether threads may use a lane is a person's step, off as well as on: an agent asks for it, it never flips the switch. */
const vibeLaneIsForAPerson = (
  operation: string,
  account: string,
  change: { readonly runVibe?: boolean | undefined },
): Effect.Effect<Verdict, never, Kernel> => {
  if (change.runVibe === undefined) return Effect.succeed(Verdict.allow)
  const flag = change.runVibe ? '--run-vibe' : '--no-run-vibe'

  return Effect.map(Effect.all([PersonGate.allows(vibeStep(operation, account, change.runVibe)), callerRootedAtOwner]), ([person, owner]) =>
    person && owner
      ? Verdict.allow
      : Verdict.deny(
          `only the owner may enable or disable an account's Vibe turns, in person: ask them to run \`notre accounts update ${named(account)} ${flag}\`. Anything else in this call works without that switch`,
        ),
  )
}

/** Tells the owner after a call that set the Vibe lane succeeded for their agent in full access. */
const vibeLaneTell = (operation: string, account: string, change: { readonly runVibe?: boolean | undefined }) =>
  change.runVibe === undefined ? Effect.void : PersonGate.tell(vibeStep(operation, account, change.runVibe))

/**
 * The spending and Vibe lane gates of `accounts.add` and `accounts.update`: who may set what, and the owner's notice
 * after a call that set it. One namespace for the four, so each caller reads `SpendingGuard.<verb>`.
 */
export class SpendingGuard {
  static readonly isForAPerson = spendingIsForAPerson
  static readonly tell = spendingTell
  static readonly vibeLaneIsForAPerson = vibeLaneIsForAPerson
  static readonly vibeLaneTell = vibeLaneTell
}
