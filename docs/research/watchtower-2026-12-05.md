# Watchtower pass: what shipped since 2026-11-28 that maocode lacks (2026-12-05)

Question: what did t3code, OpenCode, Claude Code, Codex, pi and DSH ship between 2026-11-28 and 2026-12-05 that maocode
does not have or does worse, ranked by value for cost, and does a decided plan row already cover it?

## Method

1. **Watchtower run on a scratch home** (`NOTRECODE_HOME=<tmp>/wt-home`, this workspace's CLI):
   `mao plugins enable watchtower`, then
   `mao watchtower scan --source t3code --source opencode --source dsh --source pi --source claude-code --source codex`,
   then `mao watchtower report --input '{"writeTo":"<tmp>/COMPARISON.md"}'`. Result: one scan, six sources, 50 commits
   each for the git checkouts, 521 / 207 / 139 / 697 / 129 / 69 signals, no warnings, a 594-line report.
2. **Release notes fetched by hand** on 2026-12-05, entries dated 2026-11-28 or later, read as data:
   [t3code releases](https://github.com/pingdotgg/t3code/releases.atom) (10 nightlies),
   [OpenCode releases](https://github.com/anomalyco/opencode/releases.atom) (v2.4.3–v2.4.5),
   [Claude Code CHANGELOG](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md) with release dates
   from its [releases feed](https://github.com/anthropics/claude-code/releases.atom) (2.1.333–2.1.337),
   [Codex changelog](https://developers.openai.com/codex/changelog) (CLI 0.173.0, 0.174.0),
   [pi releases](https://github.com/badlogic/pi-mono/releases.atom) (v1.8.0) and
   [DSH releases](https://github.com/deepseek-ai/deepseek-harness/releases.atom) (v0.2.3-alpha.3, 2026-11-28).
3. **maocode side** read from this checkout: `mao ops list --json`, plugin sources and `plans/*.md`. A claim nobody
   checked is marked `⚠`, never "missing".

Value / cost: **H/M/L** value for a plugin-first harness that wraps official CLIs; cost **S** (a day, one plugin),
**M** (a few days or two plugins), **L** (a new subsystem). "Plan row" names a status-tagged row that already decides
it; "none" means no row was found.

## What the watchtower run itself showed

1. The DSH source is a pnpm store path, not a git checkout: `head` null, 0 commits, no changelog. Its releases feed
   (above) is the only place DSH's changes showed up. Pointing the source at the GitHub repository's feed would fix it.
2. The `~/.references` checkouts the scan reads in place stop at 2026-11-24 to 2026-11-26 (`git log -1`), so the
   report's "Changelog" for OpenCode (v2.4.1), Claude Code (2.1.332) and Codex ("Unreleased") predate the window. The
   README's refresh step was not run here because those checkouts are shared with other workspaces.
3. The t3code feed contributes release titles only ("T3 Code Nightly …"), not the highlight bullets in each body, and
   Codex's feed carries empty alpha entries: the report's "Recent notable changes" misses every item below. Reading the
   first `<ul>` of a feed entry body would surface them.
4. No feature was detected or lost (first scan in this home), and the ranked "They have, we don't" list is the curated
   baseline, unchanged by this week's releases.

### Re-run after the fixes (2026-12-05, 17:30)

The three follow-ups above now land in the plugin: a feed entry's release-note items are signals and the changelog
section of a feed-only source (credits like `by @user in #123` stripped, DSH's bilingual notes keep the English half);
DSH and pi read their GitHub releases feeds; and the `~/.references` copies carry `refreshLocal`, so an online scan
fetches each one's remote default branch and checks it out detached first (a dirty copy or a jj repository is read as
it stands). Same six sources, a new scratch home, this workspace's CLI:

1. All five checkouts moved to 2026-12-05 commits; no warnings; 588 / 356 / 275 / 910 / 129 / 69 signals (pi +194
   from its feed, DSH 275 now with release notes), 14.7 s wall time.
2. The report's "Changelog" rows now hold the newest notes: t3code nightly 5772 highlights, OpenCode v2.4.5 (from the
   refreshed checkout), DSH v0.2.3-alpha.4, pi v1.8.0, Claude Code 2.1.337. Codex still shows the checkout's
   `Unreleased` section: its feed carries alpha tags with no notes, and its curated changelog is the
   [developers page](https://developers.openai.com/codex/changelog), which is not a feed.

### New since the morning pass

DSH v0.2.3-alpha.4 (released 2026-12-05 14:38 UTC) and t3code nightlies 5748–5772 were not in the morning list. Read
from the scan's signals, as data:

| #   | What shipped (who, when)                                                                                                                                       | maocode today                                                                                                                       | Value | Cost |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----- | ---- |
| N1  | **Tools on a remote host over SSH under the sandbox policy** (file reads and writes, search, shell, programmatic calls; DSH Environment plugin, experimental). | `plugins/compute-ssh` runs work on a host; whether a thread's file and search tools follow it under the sandbox policy ⚠ unchecked. | M     | M    |
| N2  | **Resume interrupted sessions after a restart**, automatically or after a confirmation (DSH session auto-resume plugin).                                       | Golden rule 14 makes long jobs resume by default; the confirm-before-resume choice ⚠ not found.                                     | M     | S    |
| N3  | **Telegram adapter** for the IM bridge, bots and user accounts, streaming replies; bot management by QR code (DSH).                                            | `chat-bridge` + `chat-discord` only (◐).                                                                                            | L     | M    |
| N4  | **Archive all sessions of a workspace** in one menu entry (DSH).                                                                                               | Bulk archive ⚠ not found (no `archiveMany`-style operation in a source search).                                                     | L     | S    |
| N5  | **Invalid tool arguments retry the request** instead of ending the turn (DSH, DeepSeek Messages).                                                              | ⚠ unchecked in `agent-loop`.                                                                                                        | M     | S    |
| N6  | **Collapsed session panel shows ongoing work** as icons and counts (DSH); **recent thread searches** recalled or cleared (t3code 5748).                        | ⚠ unchecked in the web shell.                                                                                                       | L     | S    |
| N7  | **Undo in an open file never overwrites an agent's on-disk edits** (t3code 5748).                                                                              | maocode has no editor buffer of its own; n/a until one ships.                                                                       | L     | —    |

## Ranked: shipped there, missing or weaker here

| #   | What shipped (who, when)                                                                                                                                                                 | maocode today                                                                                                                                                                                                  | Value | Cost | Plan row                                                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---- | -------------------------------------------------------------------- |
| 1   | **MCP gateway for every agent**: MCP servers signed in once in the app are served to every agent, CLI agents included (t3code nightly 12-05, "Labs MCP gateway", #47943).                | `mao mcp serve` exists, but `plugins/agent-runtimes` passes no MCP config to a wrapped Claude Code / Codex turn (no `mcp` flag in its sources ⚠), so a CLI agent sees none of maocode's servers or operations. | H     | M    | none                                                                 |
| 2   | **MCP servers survive a dropped connection**: tools stay listed and reconnect on the next call; a new session starts from each server's saved tool list (OpenCode v2.4.5).               | `plugins/mcp/src/client.ts` reconnects only an expired session; a closed one fails the call with "run mcp.servers.refresh". Startup from a saved tool list ⚠ unchecked.                                        | H     | S    | none (the folded plugin UI rows in plans/31 cover the UI only)       |
| 3   | **Hooks can fail closed**: a synchronous hook sets `onFailure: block`, so a PreToolUse check that errors stops the tool (Codex 0.173.0, #62831).                                         | `plugins/external-hooks/src/hooks.ts:103`: a hook that errors or times out yields `allow`. No opt-in to block.                                                                                                 | H     | S    | none                                                                 |
| 4   | **Remote MCP sign-in (OAuth) once, reused**: t3code MCP management (12-05), Claude Code `claude mcp add --web` (2.1.336), Codex OAuth endpoint discovery from a config server (0.173.0). | No OAuth in `plugins/mcp/src`; `mao mcp` has `add/list/refresh/remove/serve`. Headers take `secret:ALIAS` only.                                                                                                | H     | M    | plans/13-cli.md lists `mao mcp login/logout` (wave row, not built)   |
| 5   | **Connectors tab / MCP settings**: add and test a custom MCP server, install official connectors (DSH 0.2.3-alpha.3); import servers from other agents' configs (t3code 12-05).          | The MCP island reads, reconnects and removes only ("no configuration editor", `plugins/mcp/src/ui/servers.ts:22`); no import from Claude/Codex config.                                                         | M     | M    | the folded plugin UI rows in plans/31 (`mcp` row, P1, not `DECIDED`) |
| 6   | **Stop provenance**: an `Interrupt` hook event says whether a person, another session or the system stopped the turn; `session.stop` carries `source` and `via` (Claude Code 2.1.336).   | `external-hooks` emits PreToolUse, PostToolUse and Stop; no interrupt event, and a stop reason with its origin was not found in `agent-loop` ⚠.                                                                | M     | S    | none                                                                 |
| 7   | **REVIEW.md-driven review**: `/code-review` follows the root `REVIEW.md` and folder-level ones above a change (Claude Code 2.1.333, 2.1.335).                                            | `plugins/reviews` has no REVIEW.md lookup; `instructions` resolves AGENTS.md-style files ⚠ not REVIEW.md.                                                                                                      | M     | S    | none                                                                 |
| 8   | **Jump to a thread by id, deep links**: paste a session id into the palette, `opencode://session/<id>` links (OpenCode v2.4.4); copy session id (DSH).                                   | Palette thread-id lookup ⚠ not found in `apps/web/src/web/palette*`; deep links are G36. Taken up the same day (see the web palette change).                                                                   | M     | S    | plans/11-feature-gap.md G36 (`CANDIDATE`, "not in plans")            |
| 9   | **Status with live quota**: `/status` opens tabs with live usage, rate limits and the chat's confirmed permissions, each copyable (Codex 0.174.0).                                       | `mao status` shows a verdict, Installation, Model & approvals, Activity; account quota lives in `ai-accounts` ◐, not in status ⚠.                                                                              | M     | S    | plans/13-cli.md `mao status` row (built; quota not in it)            |
| 10  | **Stopped-turn diff and faster stop**: review files changed during a turn after stopping it; stop without waiting on queued messages (t3code nightlies 12-05).                           | `reviews.changes` diffs a thread's workspace ⚠ per turn after a stop unverified; the queue sends after the turn completes (web-thread-ux row 14).                                                              | M     | S    | plans/work/web-thread-ux.md row 14 (queue only)                      |
| 11  | **Task-list nudges**: opt-in reminders that make the agent review unfinished todos after N replies with no list update (DSH 0.2.3-alpha.3).                                              | `agent-plan` keeps the list; no nudge found ⚠. Spends tokens, so off by default.                                                                                                                               | L     | S    | none                                                                 |
| 12  | **Find in thread on the web**: incremental search of loaded messages (`f`, `super+f`, `/find`) (OpenCode v2.4.3, experiment).                                                            | TUI finds text in the open thread (VISION ◐); web: nothing found ⚠. `threads.search` is cross-thread full text.                                                                                                | L     | S    | none                                                                 |
| 13  | **MCP stateless revision 2026-07-28** for servers that reject `initialize` (pi v1.8.0); shared MCP connections that accept old servers (Codex 0.173.0).                                  | `plugins/mcp` protocol version support ⚠ unchecked; a server that rejects `initialize` would fail to connect.                                                                                                  | M     | M    | none                                                                 |
| 14  | **Stop one agent of a workflow, others continue** (Claude Code 2.1.333); **run a running skill in the background** (2.1.337).                                                            | `workflows`/`delegation` per-child cancel ⚠ unchecked.                                                                                                                                                         | L     | S    | none                                                                 |
| 15  | **Reasoning summary mode** (Auto / Concise / Detailed / None) per chat (Codex 0.174.0).                                                                                                  | `reasoningEffort` is a setting; no summary mode.                                                                                                                                                               | L     | S    | none                                                                 |

### Already covered (shipped there, maocode has it)

1. Run an automation now (OpenCode v2.4.5) — `triggers.fire`, Run now in the thread automations part.
2. Record usage a message does not carry, e.g. a subagent's (pi `appendUsage`, v1.8.0) — `usage.record`.
3. Give an agent tasks from group chats (DSH IM plugin) — `chat-bridge` + `chat-discord` (◐: Discord only).
4. Install a plugin from a git address (Claude Code 2.1.337) — `plugin-manager` git installs (◐, plans/14 15.4).
5. Decision / classifier models (pi v1.8.0) — `decide`.
6. A plugin answers model HTTP requests itself (OpenCode v2.4.4 `session.http.request`) — `models.invoke` takes an
   `impl` contribution by construction.
7. Update remote workers (OpenCode `opencode machine update`) — `fleet` update (◐).
8. Automations view across servers (OpenCode v2.4.3) — triggers panel and `triggers.list` (◐ per installation).

## Top 8

1. **MCP gateway for wrapped CLI agents** (t3code) — H/M, no plan row: hand each Claude Code / Codex turn an MCP config
   that points at `mao mcp serve` (maocode's operations and its configured servers), so golden rule 7's CLI agents keep
   maocode's tools.
2. **MCP reconnect on next call + saved tool list** (OpenCode) — H/S, no plan row: a closed server reconnects on call
   like an expired one already does; boot from the last tool list instead of waiting.
3. **Opt-in fail-closed hooks** (Codex) — H/S, no plan row: `onFailure: 'block'` on an external hook, default stays
   `allow`.
4. **Remote MCP OAuth, signed in once** (t3code, Claude Code, Codex) — H/M: `mao mcp login/logout` is listed in
   plans/13-cli.md but not built; store tokens as `secret:ALIAS`.
5. **MCP settings: add, test, import from Claude/Codex configs** (DSH, t3code) — M/M: the plugin-ui `mcp` row (P1) is a
   work-plan row, not `DECIDED`.
6. **Interrupt event with who stopped the turn** (Claude Code) — M/S, no plan row.
7. **REVIEW.md-driven reviews, folder-level** (Claude Code) — M/S, no plan row.
8. **Jump to a thread by id in the palette + deep links** (OpenCode, DSH) — M/S: G36 is `CANDIDATE` only.

Unverified (`⚠`): every maocode-side cell marked so above was inferred from a source search, not a run; check it
before a plan row is written. Watchtower follow-ups (DSH source, feed bodies, stale checkouts) are in "What the
watchtower run itself showed".
