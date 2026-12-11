# Fleet threads in the web UI

Status: `DECIDED` (owner ask 2026-12-11, web-ux lead brief d10): slices 1–4; slice 5 `CANDIDATE`. Supersedes the
unlanded `fleet-threads.md` draft (`4003456e`, lead-fleet workspace); its page merge (`3853ecf1`) is slice 1's first
commit.

Owner, verbatim: "we rly need a way to easily see a remote thread (from maocode to another maocode) on web; i know on
CLI we have a bunch of stuff but we should just make it super easy to see even threads that were started on another
host as long as its in our fleet".

## What exists (main `978cabc1`, 2026-12-11)

1. **Paired servers** are the fleet's thread hosts: `web-app.servers` = `{name, url, token: secret:SERVER_<NAME>}`
   (`plugins/web-app/src/contracts.ts:19`), written by "Add a machine…" / `mao servers add` (`pairing.ts` `addServer`).
   The token is the owner's web-auth session there. `web-app` already calls them server-side with it:
   `callServer` = `POST <url>/invoke/<op>` (`plugin.ts:174`), `web.serverInvoke` (allowlisted reads, `:235`),
   `web.serverStart` (start a thread there, returns a link that opens it **on the other host's web**, `:244`).
2. **CLI pairing** (`mao … --server <name>`): `@maocode/transport/client` `connect(url, {token})`
   (`packages/transport/src/client.ts:290`): WebSocket, reconnect forever, streams resume from their cursor, queries
   replayed after a drop, `status` stream. No plugin uses it server-side yet.
3. **`runs.elsewhere`** (`plugins/runs/src/elsewhere.ts:113`, panel `plugins/runs/src/ui/elsewhere.ts:92`): lists paired
   servers by name and, with `--probe`, asks each `runs.list`; `ownerCaller` (`:56`) is the "only the owner borrows the
   stored token" rule. Runs only, no thread view.
4. **Federation** (`federation.enabled`, did:key, a capability per thread, `mao share`/`accept`): already does the whole
   read/act path for `mao://<owner>/thread/<id>` rows: `threads.list` finalize merge (`plugins/federation/src/plugin.ts:1147`),
   `threads.watch` around (`:1184`), `threads.get`/`messages.{send,list,watch}` route impls (`:1094`, `:1202–1302`),
   `runs.*`, `agent.steer/interrupt/events`, rename/archive arounds (`remote-thread-routes.ts:486–657`), id rewriting
   (`remote-run-ids.ts` `qualify`). Built for two owners: public address, restart, one share per thread.
5. **Fleet hosts** (`fleet.hosts`, `plugins/fleet/src/contracts.ts:242`) are compute workers: they run turns for this
   coordinator's threads and hold none. `threads.facts.host` names the worker a turn ran on (`facts-contracts.ts:39`).
6. **Web list**: `isRemoteThread` = `mao://` prefix draws a "Remote" chip (`plugins/threads/src/ui/thread-list.ts:1205,2351`);
   groups are `state | project` (`ui/list-url.ts:16`). Rights: `threads.access` → composer or "View only"
   (`apps/web/src/web/shell/thread/thread-rights.ts`).

Missing for the web: no paired server's thread reaches `threads.list`; nothing routes a thread read to a paired server;
no per-host reachability the list can draw; no host grouping.

## Design

A paired server is trusted as the owner's fleet: no share step. This server proxies; the page keeps calling its own
`threads.list`, `messages.watch`, … and never sees the token (it stays here; a phone reaches only this server).

1. **Link pool** (`web-app`, `server-links.ts`): one lazy `TransportClient` per paired server, opened on first use,
   scoped to the plugin generation, reconnecting with the client's own schedule. Its `status` feeds `web.servers`
   (`status: online | connecting | offline`, `lastSeenAt`). Reconnect safety is the client's: streams resume from cursor.
2. **Id**: `server:<name>/<id>` for a thread or run there (the form `runs.elsewhere` already uses for a server row). One
   parser, one `qualify` that prefixes the thread and run ids in an answer and strips them from an input.
3. **Owner only**: paired rows and routes exist for a caller `callerRootedAtOwner` (`@maocode/kernel`) accepts; a guest
   or paired device here never borrows the token. A forwarded `threads.list` carries `localOnly: true`, so two servers
   paired both ways never ask each other in a loop.
4. **List**: `threads.list` finalize (`band: 'outermost'`) asks every paired server's first page concurrently (1.5 s
   budget each), merges with the shared page merge (`@maocode/threads/page-merge`, also used by federation). A server
   that misses the budget contributes its **last-known rows** (memory cache), so the row does not vanish; unknown before
   the first answer. `threads.facts` for `server:` ids is forwarded; `host` = the server's name; an offline host's rows
   get `state` from the cache and the list draws them dimmed with "offline".
5. **Open** (around/route impls, like federation's): `threads.get`, `threads.access`, `messages.list`, `messages.watch`,
   `runs.list`, `runs.get`, `runs.watch`, `agent.events` → `client.invokeById` / `client.stream` on the link.
6. **Act** when the host grants it: `messages.send`, `agent.run`, `agent.steer`, `agent.interrupt`, `runs.approve`,
   `runs.reject` forwarded; the rights come from the host's own `threads.access` (unknown → offered, host decides).
   It spends that machine's accounts (lead, 2026-12-11: yes for the owner), so the run row names the host's account.
7. **Web**: the row chip shows the host's name (monitor icon, like the fleet-worker row) instead of "Remote"; a third
   list group `host` (Tailscale Machines / Linear group-by: one header per host with its status dot + "offline · 3m");
   an offline host's thread view shows the last messages with one bar "cachyos is offline · retrying" (the page's own
   reconnect bar pattern), never an error wall.
8. **Switch**: `web-app.serverThreads` (default `true`); off = today's behavior, nothing dialed.

References (adopt-from-reference): federation routes (adopt the shape, same seams), DSH remote threads (host label in
the row, open in place), Tailscale Machines / Linear grouping (host header with status), VS Code Remote (status of the
link in one place). Reject: a second transport, copying threads locally (federation mirror), a per-thread share.

## Slices (each failing-first; proof = two scratch kernels, B served on loopback with `serve`, A pairs it)

| #   | Slice                                                                                                                               | Status      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 1   | Page merge shared + link pool + `threads.list`/`threads.facts` merge + `web.servers` status; offline B keeps last-known rows        | `DECIDED`   |
| 2   | Open live: get, access, messages list/watch, runs list/get/watch, agent.events; B drop + restart → A's watch resumes, no duplicate  | `DECIDED`   |
| 3   | Act: send, run, steer, interrupt, approve/reject on B's thread from A; refused when B's rights say so                               | `DECIDED`   |
| 4   | Web: host chip, group by host, offline row/header and thread bar; captures 1280+390; visual council ≥ 8                            | `DECIDED`   |
| 5   | Live list: `threads.watch` merges each link's watch (new remote thread appears without reload)                                      | `CANDIDATE` |

Resume here: slice 4 (slice 1 on `l-d10-fleet-1`, slices 2–3 on `l-d10-fleet-2`).

Default on (`web-app.serverThreads`, unset = on) once a server is paired.
