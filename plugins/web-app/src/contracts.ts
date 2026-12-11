import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * The servers this installation signs into: listed by name, opened with a link the paired server mints, and asked for
 * the folders and start options the new-thread page shows. Signing a browser in to this server is `web-auth`'s.
 */

const Millis = Schema.Int

const Bounded = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max))

/** Why a call about a paired server failed, with the next step: pair it again, start it, or fix the name. */
export class WebServerFailure extends Schema.TaggedError<WebServerFailure>()('WebServerFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * How this server's link to a paired server stands: `unknown` before anything asked it, `online` while its socket is
 * welcomed, `connecting` while it redials after a drop, `offline` when the last dial failed.
 */
export const LinkStatus = Schema.Literals(['unknown', 'online', 'connecting', 'offline'])
export type LinkStatus = typeof LinkStatus.Type

export const webServers = defineOperation({
  id: 'web.servers',
  kind: 'query',
  description:
    'The servers this installation can sign into, by name: their URLs, never their tokens, and how the link to each stands (unknown until something asked it, online, connecting, offline) with when it last answered. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({
    servers: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String, status: LinkStatus, lastSeenAt: Schema.NullOr(Millis) })),
  }),
  error: WebServerFailure,
})

export const webOpen = defineOperation({
  id: 'web.open',
  kind: 'mutation',
  description:
    'Ask a configured server to mint a login link and return it, so the browser can navigate there. The stored token never leaves the server. Runs only when the user asked.',
  input: Schema.Struct({ server: Bounded(80) }),
  output: Schema.Struct({ link: Schema.String, expiresAt: Millis }),
  error: WebServerFailure,
})

/**
 * What the page may ask a paired server through `web.serverInvoke`: its folders and what a thread there can start from
 * (the new-thread page), and its secret names (Settings › Secrets' machine picker; names only, never a value), nothing
 * else. A thread is started there with `web.serverStart`, which is one use case, not a passthrough.
 */
const serverInvokeOperations = [
  'runtime.info',
  'projects.list',
  'projects.browse',
  'projects.add',
  'projects.clone',
  'projects.cloneProgress',
  'workspaces.startOptions',
  'workspaces.startDefault',
  'secrets.list',
] as const

export const webServerInvoke = defineOperation({
  id: 'web.serverInvoke',
  kind: 'mutation',
  description: `Call one operation on a paired server (\`web.servers\`) with the token this installation keeps for it, for the new-thread page's start bar and Settings › Secrets: ${serverInvokeOperations.join(', ')}. The token never leaves this server. Runs only when the user asked.`,
  input: Schema.Struct({
    server: Bounded(80).annotate({ description: 'A paired server’s name, as web.servers lists it.' }),
    operation: Schema.Literals(serverInvokeOperations).annotate({ description: 'The operation to call there.' }),
    input: Schema.Json.annotate({ description: 'Its input, as that server’s contract takes it.' }),
  }),
  output: Schema.Json,
  error: WebServerFailure,
})

export const webServerStart = defineOperation({
  id: 'web.serverStart',
  kind: 'mutation',
  description:
    'Start a thread on a paired server: create it there (in its own new workspace when `workspace` is given), post the first message, run its default agent, and return the link that opens the thread there, signed in. The token never leaves this server. Runs only when the user asked.',
  input: Schema.Struct({
    server: Bounded(80).annotate({ description: 'A paired server’s name, as web.servers lists it.' }),
    title: Bounded(200).annotate({ description: 'The thread title.' }),
    text: Schema.String.check(Schema.isMaxLength(100_000)).annotate({ description: 'The first message.' }),
    project: Schema.optionalKey(Bounded(4096)).annotate({ description: 'A folder on that server; omitted runs in its own folder.' }),
    workspace: Schema.optionalKey(
      Schema.Struct({ base: Schema.optionalKey(Bounded(200)).annotate({ description: 'The bookmark or branch to start from.' }) }),
    ).annotate({ description: 'Give the thread its own new workspace of the folder there.' }),
  }),
  output: Schema.Struct({
    /** The thread id on that server. */
    thread: Schema.String,
    /** `<origin>/?thread=<id>#login=<code>`: opens the thread there, signed in, once. */
    link: Schema.String,
  }),
  error: WebServerFailure,
})

const ServerAddress = Bounded(4096).annotate({
  description: 'The address `mao serve` printed (http://box:7340), or the whole one-use link `mao web login` printed (…#login=<code>).',
})

export const serversCheck = defineOperation({
  id: 'servers.check',
  kind: 'query',
  description:
    'Test whether a `mao serve` answers at an address before pairing it: asks its `/health`, and says whether the pasted link carries its one-time code and which name the pairing would get. Sends no code and stores nothing. Read-only.',
  input: Schema.Struct({ url: ServerAddress }),
  output: Schema.Struct({
    /** The server's origin, what the pairing records. */
    url: Schema.String,
    /** The pasted link carried its `#login=` code: `servers.add` needs no separate code. */
    code: Schema.Boolean,
    /** A name for the pairing, from the address's host (`box` for `box.tail1234.ts.net`). */
    name: Schema.String,
  }),
  error: WebServerFailure,
})

export const serversAdd = defineOperation({
  id: 'servers.add',
  kind: 'mutation',
  description:
    'Pair a remote `mao serve`: redeem the one-time code its `mao web login` printed for a token, store the token through the secret store and record the server in `web-app.servers`, which `web.servers`, `--server <name>` and the Runs on menu read. The token is never returned. `mao servers remove` reverses it. Runs only when the user asked.',
  input: Schema.Struct({
    name: Bounded(80).annotate({ description: 'The name `--server <name>` and the Runs on menu use (letters, digits, dots, dashes, underscores).' }),
    url: ServerAddress,
    code: Schema.optionalKey(Bounded(512)).annotate({ description: 'The one-time code from `mao web login`; omit it when `url` is the link itself.' }),
    replace: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Pair a name that is already configured again, replacing its token.' }),
  }),
  output: Schema.Struct({ name: Schema.String, url: Schema.String, reference: Schema.String }),
  error: WebServerFailure,
})

/** One machine Add a machine… offers before anything is typed: picking it fills the address and the name. */
const SuggestedMachine = Schema.Struct({
  name: Schema.String,
  /** The address `servers.check` is asked, `http://box-a.tail0000.ts.net:7340`. */
  url: Schema.String,
  /** The plugin that knows this machine (`tailscale`). */
  source: Schema.String,
  online: Schema.Boolean,
  os: Schema.NullOr(Schema.String),
})

export const serversSuggest = defineOperation({
  id: 'servers.suggest',
  kind: 'query',
  description:
    'Machines worth pairing that a plugin knows about (a tailnet’s peers, for one), with the address to test, and one note per source that could not answer, carrying its next step. Answers nothing until a plugin contributes. Probes nothing and stores nothing. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({
    machines: Schema.Array(SuggestedMachine),
    notes: Schema.Array(Schema.Struct({ source: Schema.String, message: Schema.String })),
  }),
})

export const operations = [webServers, webOpen, webServerInvoke, webServerStart, serversCheck, serversAdd, serversSuggest] as const
