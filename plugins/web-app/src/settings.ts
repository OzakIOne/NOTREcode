import { WebServer } from '@maocode/runtime-contracts/servers'
import { Schema } from 'effect'

/**
 * `plugins.builtin.web-app.config`: the servers this installation signs into. Every field has a default, so `{}` works.
 * How a browser signs in to this server is `plugins.builtin.web-auth.config`.
 */
export const WebAppOptions = Schema.Struct({
  /** Servers shown by `web.servers` and reached by `web.open` (`mao web open <name>`). */
  servers: Schema.optionalKey(Schema.Array(WebServer).check(Schema.isMaxLength(32))).annotate({
    description: 'Servers shown by `web.servers` and reached by `web.open` (`mao web open <name>`).',
  }),
  serverThreads: Schema.optionalKey(Schema.Boolean).annotate({
    description: "List the paired servers' threads beside this server's own and open them here; on unless set to false.",
  }),
})
export type WebAppOptions = typeof WebAppOptions.Encoded
