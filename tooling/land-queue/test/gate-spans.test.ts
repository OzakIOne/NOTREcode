import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/** When a gate held its host: the start and end rows `land()` and the gate's traps write to `gate-spans.tsv`. */
describe.concurrent('the record of a gate on its host', () => {
  stubParts('./gate-spans-stub.sh', {
    'says from when to when it ran, under which rules, with which load and helpers': { part: 'green', checks: 5 },
    'has an end for every way out': { part: 'outcomes', checks: 4 },
    'names a stopped gate, and keeps the start of one killed outright': { part: 'killed', checks: 2 },
    'stays bounded and never stops a gate': { part: 'bounded', checks: 2 },
  })
})
