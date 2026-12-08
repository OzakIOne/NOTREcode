import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * `serve.restart`: the one way a running `mao serve` is replaced by the current build without interrupting anything
 * (plans/03-harness.md "Zero-downtime `mao serve` restart"). Light on purpose (kernel + effect only): the CLI, the web
 * Update panel and an agent tool name it without the runtime's composition root.
 */

/**
 * Set by a `mao serve --hot` on the successor it starts: when that successor was started, in epoch milliseconds. A core
 * file saved since then reached neither server (the old one already handed over, the new one not yet watching), so the
 * successor hands over once more when it finds one.
 */
export const hotSinceVariable = 'MAOCODE_HOT_SINCE'

/**
 * Set by a `mao serve --hot` on the successor it starts: when that successor was started, in epoch milliseconds. A core
 * file saved since then reached neither server (the old one already handed over, the new one not yet watching), so the
 * successor hands over once more when it finds one.
 */
export const hotSinceVariable = 'MAOCODE_HOT_SINCE'

export class ServeRestartFailed extends Schema.TaggedError<ServeRestartFailed>()('ServeRestartFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const ServeRestarted = Schema.Struct({
  /** The server that answered: it stops accepting once the next one binds, finishes the turns it drives, then exits. */
  previousPid: Schema.Int,
  /** The server that takes the port over. */
  nextPid: Schema.Int,
  /** The address both serve, one after the other: pages reconnect to it on their own. */
  url: Schema.String,
  /** Where the next server writes what it prints. */
  log: Schema.String,
})
export type ServeRestarted = typeof ServeRestarted.Type

export const serveRestart = defineOperation({
  id: 'serve.restart',
  kind: 'mutation',
  description:
    "Restarts this installation's `mao serve` on the build installed now, interrupting nothing: a new server boots, takes the same port over, and the old one stops accepting, finishes the turns it drives (external CLI turns included, up to its drain cap) and exits, while open pages reconnect and resume their streams. Answers once the new server is started; `mao serve restart` waits until it serves. Runs only when the user asked.",
  input: Schema.Struct({}),
  output: ServeRestarted,
  error: ServeRestartFailed,
})
