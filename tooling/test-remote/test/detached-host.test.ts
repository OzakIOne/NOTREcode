import { stubRows } from './stub-part.ts'

/** What a host keeps and leaves behind, and the lines of a whole-tree check: the folder of compiled modules a lane gets, a run
 * taken back while the queue looks at it, a stub that is killed, and the preflight, handover and nightly lines. Ten of the
 * twenty-one parts of `detached.test.ts`, whose recorded time a landing gate compares with 90 s before it runs a file. */
stubRows('the whole-tree lines, and what a host keeps or leaves behind', {
  'preflight-small': 5,
  preflight: 4,
  'preflight-red': 3,
  'one-tree': 4,
  nightly: 3,
  handover: 4,
  orphans: 1,
  modules: 6,
  vanishes: 1,
  killed: 2,
})
