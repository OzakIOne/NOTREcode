# @maocode/chat-bridge-worker — the Discord bridge on a Cloudflare Durable Object

The chat bridge's Discord side without a Gateway socket ([decision and cost table](../../plans/work/chat-bots.md#cloudflare-polling-cadence-and-cost)):

1. **Slash commands and buttons** arrive as Discord's signed HTTP interactions. The Worker checks the Ed25519 signature
   and a 5-minute replay window before anything wakes; the object acknowledges privately inside Discord's 3 s, queues the
   command for the server, keeps the interaction token to itself and edits the reply when the server answers.
   Autocomplete is answered from the choices the server last published. A button press is acknowledged as a deferred
   update (type 6) and relayed; the server answers it privately (`Answer`) or settles it (`Update`), which rewrites the
   message the button sits on (`PATCH …/messages/@original`) with no buttons left.
2. **Plain messages** are read by an alarm: one alarm per bot reads every due place's history after its cursor. A place
   with activity in the last 5 minutes is read every 2 s; each empty read after that doubles the delay up to 60 s. Idle places share one
   one-minute grid and are read early when an alarm fires anyway, so ten idle channels cost one alarm a minute. A 429
   or an empty bucket reschedules the place, never sleeps.
3. **The owner's maocode server dials out** to the object: a hibernatable WebSocket (`/relay/socket`, first frame
   `Hello` with the relay token) pushes each event as the alarm queues it; `GET /relay/events` + `POST /relay` is the
   HTTP pull for hosts that cannot hold a socket. Events are acked after the server handled them and replayed otherwise.

The events are the chat-bridge contracts' own shapes (`ChatInbound`, `ChatCommand`), so `RelayClient.run` (`@maocode/chat-discord/relay`) feeds
the same handlers the Gateway listener feeds.

## Layout

```
src/worker.ts        Worker entry: /health, /discord/interactions (signature gate), /relay/* (bearer gate) → the object
src/object.ts        ChatBridgeObject: SQLite places/outbox/interactions, alarm poller, relay socket and HTTP routes
src/schedule.ts      adaptive cadence, cursor and ordering (pure)
src/interactions.ts  signature + replay window, interaction routing (pure)
src/discord.ts       history read with rate-limit headers, interaction answers
alchemy.run.ts       the deploy: Worker, Durable Object namespace, bindings (secrets from the environment)
wrangler.jsonc       the local workerd config the system test runs (no secrets)
```

The relay protocol (`@maocode/chat-discord/relay-wire`) and the server side that dials the object
(`@maocode/chat-discord/relay`) live in chat-discord: the Worker already depends on it, and the server's listener is
chat-discord's.

## Deploy (the owner)

Deployed 2026-12-06 with [Alchemy](https://alchemy.run) to `https://maocode-chat-bridge.astahmer.workers.dev`.
`alchemy.run.ts` declares the Worker, the `ChatBridgeObject` Durable Object namespace (SQLite; Alchemy ships the
`new_sqlite_classes` migration) and the bindings. Alchemy keeps its state in the Cloudflare account
(`Cloudflare.state()`), so nothing lands in the repository; `wrangler.jsonc` is only the local workerd config the system
test runs.

Credentials: Alchemy's Cloudflare login (`pnpm exec alchemy login`, an OAuth profile under `~/.alchemy`, once per
machine) or `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` (Workers Scripts edit) in CI. The Worker's three secrets
come from the environment at deploy time and are bound as `secret_text`:

1. `DISCORD_BOT_TOKEN` — the bot token mao-live uses, `secret:DISCORD_BOT_TOKEN`.
2. `DISCORD_PUBLIC_KEY` and `DISCORD_APPLICATION_ID` — read from Discord with the bot token (`GET /applications/@me`,
   `verify_key` and `id`); neither is secret, the key is bound as one anyway.
3. `RELAY_TOKEN` — `secret:CHAT_BRIDGE_RELAY_TOKEN`, a random value (`openssl rand -hex 32`) stored with
   `mao secrets set CHAT_BRIDGE_RELAY_TOKEN` on this Mac and on mao-live (stdin or the masked prompt), which is what
   `chat-bridge.relayToken` reads.

On macOS, where `mao secrets` keeps both in the keychain (service `maocode`), from `packages/chat-bridge-worker`:

```sh
export DISCORD_BOT_TOKEN="$(security find-generic-password -s maocode -a DISCORD_BOT_TOKEN -w)"
export RELAY_TOKEN="$(security find-generic-password -s maocode -a CHAT_BRIDGE_RELAY_TOKEN -w)"
app="$(curl -s -H "Authorization: Bot $DISCORD_BOT_TOKEN" https://discord.com/api/v10/applications/@me)"
export DISCORD_PUBLIC_KEY="$(printf '%s' "$app" | node -e 'process.stdin.on("data",d=>console.log(JSON.parse(d).verify_key))')"
export DISCORD_APPLICATION_ID="$(printf '%s' "$app" | node -e 'process.stdin.on("data",d=>console.log(JSON.parse(d).id))')"

node --run plan            # alchemy plan --stage prod: the Worker, the namespace and 8 bindings
node --run deploy -- --yes # prints { url: 'https://maocode-chat-bridge.<account>.workers.dev' }
```

Check it:

1. `curl https://maocode-chat-bridge.astahmer.workers.dev/health` → `{"ok":true}`.
2. `curl -H "Authorization: Bearer $RELAY_TOKEN" https://maocode-chat-bridge.astahmer.workers.dev/relay/status` →
   `configured.botToken: true`, `applicationId: true`, no places, `servers: 0` until mao-live dials it.
3. Discord accepts the endpoint: `PATCH /applications/@me` with
   `{"interactions_endpoint_url": "<url>/discord/interactions"}` answers 200 only after the Worker answered Discord's
   signed PING with a PONG (checked 2026-12-06, then cleared again: see the switch below for why).
4. The slash commands are guild commands mao-live registers itself when it connects
   (`GET /applications/<id>/guilds/<guild>/commands` lists `/model`, `/effort`, `/profile`); the deploy does not touch
   them.

Developer Portal › Bot: keep **Message Content Intent** on (REST history returns empty `content` without it). The bot
needs View Channel and Read Message History in every watched channel and thread. Watch costs in the Cloudflare
dashboard › Workers & Pages › maocode-chat-bridge › Metrics and the Durable Objects analytics: requests, duration (GB-s)
and rows written per day against the table linked above.

Remove it: clear the Interactions Endpoint URL (below), then `pnpm exec alchemy destroy --stage prod --yes alchemy.run.ts`.

## Switch mao-live to the relay (the owner)

`chat-bridge.transport` picks how a maocode server hears Discord: `gateway` (default) holds Discord's Gateway itself,
`relay` dials out to this Worker. Posting, thread creation, history catch-up and the single-listener lock still use
Discord's REST API from mao-live with `secret:DISCORD_BOT_TOKEN`, so keep that token there. While the Interactions
Endpoint URL is set, Discord sends slash commands only to the Worker, never over the Gateway: that is why the URL is
empty until mao-live is on the relay. `CHAT_BRIDGE_RELAY_TOKEN` is already stored on mao-live (2026-12-06). On mao-live
(`ssh cachyos`, `cd ~/.maocode`, `NOTRECODE_HOME=~/.maocode`):

1. `mao config set chat-bridge.relayUrl https://maocode-chat-bridge.astahmer.workers.dev`
2. `mao config set chat-bridge.transport relay`, then `systemctl --user restart maocode-serve`.
3. `mao chat-bridge status` → `discord: ready`. `curl -H "Authorization: Bearer $RELAY_TOKEN" <worker>/relay/status`
   → `servers: 1`, and `places` lists the configured channel, every mirrored thread and every added channel.
4. Set the Interactions Endpoint URL, from this Mac (Discord sends a signed PING and saves only on the Worker's PONG):

   ```sh
   curl -X PATCH https://discord.com/api/v10/applications/@me \
     -H "Authorization: Bot $(security find-generic-password -s maocode -a DISCORD_BOT_TOKEN -w)" \
     -H 'content-type: application/json' \
     -d '{"interactions_endpoint_url":"https://maocode-chat-bridge.astahmer.workers.dev/discord/interactions"}'
   ```

   (or Developer Portal › General Information › Interactions Endpoint URL › Save). Commands sent between steps 2 and 4
   reach nobody: Discord still sent them over the Gateway nobody holds.

5. Reply in a mirrored thread: the message reaches maocode within about 2 s while the thread is active (60 s after a
   long silence); `/model` answers at once.

What changes: only one server consumes the relay, through the same lock message as the Gateway listener (a second
server, in either transport, reports `standby` and `mao chat-bridge takeover` moves it). The server dials
`wss://<worker>/relay/socket`; when that socket cannot get through (a proxy refusing WebSockets) it pulls
`GET /relay/events` every 2 s and tries the socket again every 5 minutes. Each event is acked only after maocode handled
it, so a restart replays what was not. A wrong relay token stops the listener with `refused` and the repair in
`mao chat-bridge status`. A mirror removed while the server runs is still read until the next reconnect or new mirror.

Roll back, in this order:

1. Clear the endpoint, so slash commands go back to the Gateway: the `curl -X PATCH` above with
   `-d '{"interactions_endpoint_url":null}'`.
2. On mao-live: `mao config set chat-bridge.transport gateway`, then `systemctl --user restart maocode-serve`.

Tuning: `POLL_ACTIVE_MS` (≥ 1000; 1000 is affordable on the $5 plan), `POLL_IDLE_MS`, `POLL_ACTIVE_WINDOW_MS` are read
from the environment at deploy time (defaults 2000, 60000, 300000); `POLL_MAX_PER_TICK` (≤ 45; Workers Free allows 50
subrequests per invocation) is a binding to add to `alchemy.run.ts` when needed.

## Proof

1. `pnpm exec vitest run packages/chat-bridge-worker/test/schedule.test.ts` — cadence, cursor, ordering, rate limits.
2. `pnpm exec vitest run packages/chat-bridge-worker/test/interactions.test.ts` — real Ed25519, replay window, routing.
3. `pnpm exec vitest run packages/chat-bridge-worker/test/worker.system.test.ts` — the Worker in local workerd
   (wrangler) against a loopback Discord: polling, ack, signed interaction, replay refused, answer edits the reply, a
   signed button press relayed and its `Update` rewriting the message without buttons; then
   chat-discord's adapter with `relay` set takes the lock, receives the unacked command and a live message over the
   socket and acks both, a second server stays in standby with one socket open, and a server whose socket cannot get
   through reads by HTTP pull.
4. `pnpm exec vitest run plugins/chat-discord/test/relay.test.ts` — the relay listener against an in-memory socket:
   watch list, ack after the handler, answers, touch after a post, re-watch after a new mirror, standby never dials,
   refused token.

Bundle (wrangler dry run, 2026-12-05): 1,057.66 KiB, 220.22 KiB gzip, against the 3 MB Free limit.

Not yet: measured tick duration and per-channel bucket sizes.
