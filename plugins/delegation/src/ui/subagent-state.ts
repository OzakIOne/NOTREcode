import type { TurnChild } from '../contracts.ts'

/**
 * What a live subagent is doing, in the one rule every view of it shares (owner 2026-12-27, ask c49gc8dn: the card's
 * "Running 41" held 15 that worked and 26 that only waited). A child parked on something — its background work, a
 * person's answer, an armed wake — carries `waitingOn`, and a turn that waits is not work: `delegation.threadSubagents`
 * counts the header's `running` and `waiting` with the same reading, so the lists, the card's tabs and the header can
 * never disagree.
 */
export type WaitingOn = Pick<TurnChild, 'waitingOn'>

/** A live one parked on something waits: its row never reads as running (owner 2026-12-24: "seemingly stuck subagents"). */
export const waitsOnly = (row: WaitingOn) => row.waitingOn !== undefined

/** The words a row's own state becomes: a live one that only waits reads `waiting`, everything else as it is. */
export const shownState = <State extends string>(state: State, row: WaitingOn): State | 'waiting' => (state === 'running' && waitsOnly(row) ? 'waiting' : state)
