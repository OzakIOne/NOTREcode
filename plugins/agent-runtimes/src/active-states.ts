/** The run states in which a turn still holds its thread: a second caller joins it instead of spawning a CLI. */
export const activeStates = ['queued', 'running', 'waitingApproval', 'waiting', 'paused'] as const
