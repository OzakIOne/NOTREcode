import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/** What a gate reads of the tests its deadline cut: `gates()` on a fake checkout, cache, shard run and vitest. */
describe.concurrent('a gate cut by its deadline', () => {
  stubParts('./gate-floor-stub.sh', {
    'refuses a red one file had finished with, and names the file that did not finish': { part: 'late', checks: 3 },
    'refuses a red in the shard round still running, and lands a cut round without one': { part: 'round', checks: 3 },
    'refuses a red in the cache run still running': { part: 'cache', checks: 2 },
    'gives the direct tests more time than the rest, and names the ones that did not run': { part: 'direct', checks: 2 },
    'cuts a rest whose direct tests all ended': { part: 'direct-ended', checks: 1 },
    'leaves a line whose direct tests take too long here to a faster lander, at once': { part: 'handback', checks: 4 },
    'freezes the cut rest in cut.files, names each cut file and the rest of more than ten': { part: 'cuts', checks: 5 },
    'names the file a lost shard share left unrun and never counts it as passed': { part: 'lost-share', checks: 2 },
    'replays the six known cuts by kind and sees each named and queued': { part: 'cases', checks: 12 },
  })
})
