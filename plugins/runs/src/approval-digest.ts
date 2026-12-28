import type { ProposedChange } from '@notrecode/kernel/errors'
import type { Schema } from 'effect'
import { fingerprint } from './fingerprint.ts'

/**
 * What an approval binds to (multiplayer M6): the tool, its arguments and the directory it runs in. An approve carries
 * it back with the other calls the same answer decides, so a decision made on one request never lets another one run. Collisions are not a threat here: the server
 * computes the digest and the page only echoes it.
 */
export const approvalDigest = (request: {
  readonly tool: string
  readonly input: Schema.Json
  readonly cwd: string | null
  readonly change?: ProposedChange | undefined
  readonly alike?: ReadonlyArray<{ readonly input: Schema.Json }> | undefined
}): string =>
  fingerprint({
    tool: request.tool,
    input: request.input,
    cwd: request.cwd,
    ...(request.change === undefined ? {} : { change: [request.change.target, request.change.stamp] }),
    ...(request.alike === undefined || request.alike.length === 0 ? {} : { alike: request.alike.map(call => call.input) }),
  })
