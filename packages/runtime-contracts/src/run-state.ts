import { Schema } from 'effect'

/** The states of a durable run, without the runs plugin: what drives runs, and a host that waits for one, both name them. */
export const RunState = Schema.Literals(['queued', 'running', 'waitingApproval', 'waiting', 'paused', 'completed', 'failed', 'cancelled'])
export type RunState = typeof RunState.Type

/** The states a run never leaves. */
export const terminalRunStates = ['completed', 'failed', 'cancelled'] as const satisfies ReadonlyArray<RunState>
