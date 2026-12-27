import { contribute } from '@notrecode/kernel/contribution'
import { agentTurnAdmits } from '@notrecode/runtime-contracts/turn-admission'
import { Effect } from 'effect'
import { agentStopCheck } from '../seams.ts'
import type { ContributionDomain } from './sources.ts'

/**
 * The stop-check seam: the native loop stops when the model stops, so nothing continues a turn on its own. The admission
 * seam: the loop knows no roles, so every message joins the turn that runs until a plugin that knows them says otherwise.
 */
export const seamsDomain: ContributionDomain = {
  file: 'seams.ts',
  order: 11,
  build: () =>
    Effect.succeed([
      contribute(agentStopCheck).impl({ name: 'stop', strength: 'default', run: () => Effect.succeed({ continue: false, reason: null }) }),
      contribute(agentTurnAdmits).impl({ name: 'everyone', strength: 'default', run: () => Effect.succeed({ joins: true }) }),
    ]),
}
