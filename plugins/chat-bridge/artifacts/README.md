# Chat bridge live proof, 2026-12-05

A scratch home (`NOTRECODE_HOME` and `HOME` in a temp dir, deleted afterwards), the scripted model (no model tokens), and
`mao serve --port 0` from this workspace, against the owner's server (guild `123456789012345678`) and channel #maobot
(`1578827168488628244`). The bot token was read from the owner's keychain into that one server process's environment
(`NOTRECODE_SECRET_DISCORD_BOT_TOKEN`) and never written to a file or printed. The `scratch up` harness seals the
environment, so it could not carry the token; the server was started by hand with the same sealed variables.

| File                                 | What it shows                                                                                                                                                                                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `live-2026-12-05-cli.txt`            | The `mao` calls: enable, config, `bridge status` in-process (no token: the repair) and on the server (`discord: ready as maobot`), `bridge bind`, a scripted turn, `bridge bindings`, the `unbind` preview and confirm. Paths are `<scratch>`/`<repo>`. |
| `live-2026-12-05-discord-thread.txt` | The Discord thread "maocode test 2026-12-05" read back over REST: header, the owner's maocode message, the agent's scripted reply, the closing line.                                                                                                    |
| `live-2026-12-05-desktop.png`        | 1280×800 light: the mirrored maocode thread (`shot --click "Discord bridge live proof" --expect "Scripted reply"`).                                                                                                                                     |
| `live-2026-12-05-phone.png`          | 390×844 light: the same thread (`shot --at '/?thread=<id>' --expect "Scripted reply"`).                                                                                                                                                                 |

Proven live: Gateway identify and READY with the Message Content intent, public thread creation in #maobot, outbound
owner and agent messages in order with mentions off, unbind preview and confirm with the history kept.

Not proven live: a person's Discord reply landing in the maocode thread. Bot messages are dropped by design, so it needs a
human to type in the thread while a scratch server runs; the fake Gateway tests cover it
(`plugins/chat-bridge/test/bridge.test.ts`, `plugins/chat-discord/test/adapter.test.ts`).

## Settings › Chat bridge, 2026-12-05

A scratch instance (`node verification/src/scratch/main.ts up`, scripted model) with `chat-bridge.discordApi` pointed at
a loopback fake of Discord's REST (two servers, six channels, the bot allowed View Channel and Send Messages) and a fake
token; no REST call reached Discord (the Gateway login with the fake token is refused by Discord, and the listener
reports it in `chatBridge.status`). Light theme.

| File                                     | What it shows                                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `channels-2026-12-05-picker-desktop.png` | 1280×800: Add channels open, channels grouped by server, the configured #maobot checked and marked Added.                      |
| `channels-2026-12-05-picker-phone.png`   | 390×844: the same picker as a bottom sheet.                                                                                    |
| `channels-2026-12-05-list-desktop.png`   | 1280×800: after picking #links and #agents-lab and Add 2 channels, and Links on #links: three rows with profile, mode, Remove. |
| `channels-2026-12-05-list-phone.png`     | 390×844: the same list stacked, 44 px controls.                                                                                |
