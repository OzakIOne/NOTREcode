# Use NOTREcode from an editor

`mao acp` serves NOTREcode as an [Agent Client Protocol](https://agentclientprotocol.com/protocol/v1/overview) agent, so an
editor that speaks ACP (Zed, Cursor, Goose, anything else that spawns an ACP agent) gets NOTREcode as an agent in its own
panel. This page is how an editor starts it; [plugins/acp/README.md](../../plugins/acp/README.md) has the wire mapping,
the limitations and the provenance of the schema subset.

## Install `mao` first

The agent is a process on your machine, so the editor needs the binary on `PATH`. The one line installer takes a release
binary for macOS (arm64, x64) and Linux (x64, arm64), verifies it against the release's `SHA256SUMS` and writes it to
`~/.local/bin`:

```sh
curl -fsSL https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/install.sh | sh
```

`mao --version` prints what is installed; re-running the installer is the update path. From a checkout, `pnpm install`
then `node apps/cli/src/main.ts acp` is the same program.

## From an ACP registry

[`plugins/acp/registry/maocode.json`](../../plugins/acp/registry/maocode.json) is NOTREcode's registry entry: the file a
registry index lists per agent. In Zed, `zed: acp registry` (or Agent Settings, `agent: open settings`, **External
Agents**, `Add Agent`, `Install from Registry`) reads such an index, downloads the entry's archive for the machine,
verifies its `sha256` and starts `cmd` with `args`.

What the entry declares, and why nothing else is in it:

| field                                    | value                                                       |
| ---------------------------------------- | ----------------------------------------------------------- |
| `id`, `name`                             | `maocode`                                                   |
| `version`                                | the release it pins, `0.0.2`                                |
| `description`, `repository`, `authors`   | one line, the repository, the author                        |
| `license`, `license_url`                 | MIT, linking the license text the registry requires         |
| `distribution.binary.<platform>.archive` | the release asset under `cli/<version>/`, never `/latest/`  |
| `distribution.binary.<platform>.sha256`  | that asset's digest, as the release's `SHA256SUMS` lists it |
| `distribution.binary.<platform>.cmd`     | the asset itself, `./mao-<platform>` (a raw binary)         |
| `distribution.binary.<platform>.args`    | `["acp"]`: the subcommand that serves ACP on stdio          |

NOTREcode is **not published** to the public registry yet: that is the owner's decision, not a missing step. Until then the
file is the artifact, and the two installs below give the same agent.

## Add it as a custom agent

An editor that reads no registry takes the same declaration in its settings. Zed's `~/.config/zed/settings.json`:

```json
{
  "agent_servers": {
    "maocode": {
      "type": "custom",
      "command": "mao",
      "args": ["acp"],
      "env": {}
    }
  }
}
```

Pick NOTREcode in the new-thread menu; Zed spawns `mao acp` and talks JSON-RPC 2.0 to it over stdio.

## Environment the agent reads

`env` in an entry is a map of values, so NOTREcode's entry leaves it empty: the editor's own environment is what the agent
gets, and cwd is the workspace. These variables change what it serves:

| variable                   | effect                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| `NOTRECODE_HOME`           | the installation it reads and writes (default `~/.maocode`): plugins, config, threads, accounts     |
| `NOTRECODE_PROJECT`        | the project `session/new` accepts, when the editor's cwd is not the one you want served             |
| `NOTRECODE_PROFILE`        | the user profile for that process (a shell alias per editor or per project is a small profile file) |
| `NOTRECODE_SCRIPTED_MODEL` | a JSON script of turns instead of a model: a demo or a test that spends no tokens                   |

## What a session is

Each ACP session is a NOTREcode thread in the served project, and each prompt is an ordinary turn: `messages.send` plus
`agent.run`, streamed back as `agent_message_chunk`. A tool call the run parks on becomes a permission request in the
editor, and only the person's `approve` runs the tool: the editor's own approval UI is the human-only decision, never
the agent's. Diagnostics go to stderr; stdout carries only JSON-RPC lines. Run `mao acp` from the project you want served,
and give it the same home every time so the thread you started yesterday is still in `session/list` today.

## Where the format comes from

1. The entry follows the registry's own format: `FORMAT.md` and `CONTRIBUTING.md` in
   [agentclientprotocol/registry](https://github.com/agentclientprotocol/registry) (read 2026-11-29): `id`, `name`,
   `version`, `description`, `repository`, `authors`, `license`, `license_url`, `icon` and `distribution` with `binary`
   (`archive`, `cmd`, `args`, `env`, `sha256`), `npx` or `uvx`.
2. Zed's [External Agents](https://zed.dev/docs/ai/external-agents) documents how the registry is reached
   (`zed: acp registry`) and the custom-agent `agent_servers` shape (read the same day).
3. `plugins/acp/test/registry-roundtrip.system.test.ts` proves the entry: it reads the file, checks every platform's
   pinned archive, `sha256`, `cmd` and `args`, then starts `mao acp` that way and round-trips one prompt through the
   scripted model.

Left out on purpose: `icon` (a 16 × 16 `currentColor` SVG beside the entry is required to submit, and not shipped yet),
`preview` (no unstable channel) and any field the two sources above do not document.
