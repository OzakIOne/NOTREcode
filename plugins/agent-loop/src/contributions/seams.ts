import { contribute } from '@notrecode/kernel/contribution'
import { agentTurnAdmits, agentTurnPerson } from '@notrecode/runtime-contracts/turn-admission'
import { Effect } from 'effect'
import { turnPerson } from '../own-turn.ts'
import { agentStopCheck } from '../seams.ts'
import type { ContributionDomain } from './sources.ts'

/**
 * The stop-check seam: the native loop stops when the model stops, so nothing continues a turn on its own. The admission
 * seam: the loop knows no roles, so every message joins the turn that runs until a plugin that knows them says otherwise.
 * The person seam: whose turn a thread is in, read from its runs.
 */
export const seamsDomain: ContributionDomain = {
  file: 'seams.ts',
  order: 11,
  build: () =>
    Effect.succeed([
      contribute(agentStopCheck).impl({ name: 'stop', strength: 'default', run: () => Effect.succeed({ continue: false, reason: null }) }),
      contribute(agentTurnAdmits).impl({ name: 'everyone', strength: 'default', run: () => Effect.succeed({ joins: true }) }),
      contribute(agentTurnPerson).impl({ name: 'thread-turn', strength: 'default', run: turnPerson }),
    ]),
}
