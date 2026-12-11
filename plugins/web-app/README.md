# Web app

A server serves the whole maocode web UI itself: `mao serve` answers `/` with the build it carries (`GET /`, `/assets/*`,
and each plugin's `/ui/frame/*` document under its own narrow policy). How a browser signs in is `web-auth`'s
([plugins/web-auth/README.md](../web-auth/README.md)).

- `web.servers` / `web.open <name>`: the servers this installation signs into (`plugins.builtin.web-app.config.servers`),
  and a fresh link minted by asking that server (`mao web open worker-a`). A stored token stays server-side.
- `web.serverInvoke` / `web.serverStart`: the new-thread page's start bar reads a paired server's folders and start
  options, and starts a thread there, with the token this installation keeps for it.
- Fleet threads: `threads.list` adds each paired server's threads as `server:<name>/<id>` rows, and `threads.facts`
  reads their row facts there with `host` set to the server's name. Only a caller rooted at the owner gets them. One
  WebSocket per paired server is dialed on first use and redials by itself; a server that misses the 1.5 s budget keeps
  its last-known rows, and `web.servers` says how each link stands. A forwarded list asks `localOnly`, so two servers
  paired both ways never loop. Opening such a row routes `threads.get`, `threads.access`, `messages.list|watch|send`,
  `runs.list|get|watch|approve|reject` and `agent.run|steer|interrupt|events` to that server over the same link, ids
  read back as `server:<name>/<id>`; streams resume from their cursor after a drop, a read gives up after 15 s, a
  write is never resent. Plan: [plans/work/fleet-threads-web.md](../../plans/work/fleet-threads-web.md).
- The rail foot's Copy the maocode URL puts this server's address (`runtime.info`) on the clipboard.

## Configuration

`plugins.builtin.web-app.config`:

| Field           | Default | Meaning                                                                                                  |
| --------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `servers`       | `[]`    | `{ name, url, token: "secret:ALIAS" }`, up to 32: the servers Settings › Servers and `mao web open` use. |
| `serverThreads` | on      | List the paired servers' threads beside this server's own; `false` dials nothing.                        |

## Operations

| Operation          | Kind     | Exposure        | Purpose                                                              |
| ------------------ | -------- | --------------- | -------------------------------------------------------------------- |
| `web.servers`      | query    | `@admin`        | The configured servers: names, URLs and how each link stands.        |
| `web.open`         | mutation | `@admin`        | A fresh login link from a configured server.                         |
| `web.serverInvoke` | mutation | none (Internal) | One allowlisted read on a paired server, for the start bar.          |
| `web.serverStart`  | mutation | `@admin`        | Start a thread on a paired server and return the link that opens it. |
