# @notrecode/zen

Phone-only (`<= 767 px`), composable mobile web UI for NOTREcode at `/?zen=1`.

## Opening Zen

- **Phone-only**: `/?zen=1` (or the stored phone preference) takes the browser only on phone viewports (`<= 767 px`). Desktop viewports always open the full workspace, even when following a shared `/?zen=1&thread=<id>` link.
- **Launcher**: **Zen mode** appears only in the phone **More** sheet (`shell.rail-foot`, `when: compact=false`) so desktop never renders or downloads it.
- `/?full=1` — explicit override to the full workspace shell on phone.

## Plugin-First Architecture (Replaceable & Extensible)

Zen is a thin mobile chrome that imports zero optional feature plugins (`pr-steward`, `usage`, `ai-accounts`, `fleet`, `workspace`). Every section and control is a standard `SlotItem` contribution that any plugin can add to or replace via `SlotItem.replace`:

- **`zen.tabs`** — bottom floating dock tabs, discovered live from `pageSlots`:
  - **Threads** (`zen.tab.threads`) — search, project & status filters, Sort & Group (`State` / `Project` / `None`, `Needs you first` / `Recent` / `Name`), and quick Quota shortcut.
  - **Projects** (`zen.tab.projects`) — project list + supervision detail (`Overview`, `Threads`, `PRs`, `History`, and `+ New thread`).
  - **PRs** (`zen.tab.prs`, `requires: ['prSteward.list']`) — stewarded pull requests (`Open` / `All`), detail view, and **Work on PR**.
  - **Search** (`zen.tab.search`) — live pinned features, categorized directory discovered from `pageRegistry.kinds()`, unified thread/feature/project search, and never-empty draft fallback.
  - **Usage** (`zen.tab.usage`, `requires: ['usage.dashboard']`) — `Limits` | `Tokens` | `Cost` views.
  - **Settings** (`zen.tab.settings`) — Theme (`System` / `Light` / `Dark`), dynamic show/hide switches generated from live contributed slot items, `zen.settings` extension slot, and **Open Full workspace**.
- **`zen.thread.start`** — inline new-thread controls (`zen.start.fleet`, `zen.start.model`, `zen.start.workspace`), each auto-shown only while its operations are served.
- **`zen.thread.header`** — optional thread header actions (`zen.header.diff` for the mobile **Changes** code reader with `Code` / `Files` / `Outline` / `Review`, `Viewed` state, and line annotations).
- **Zero lost plugin features in threads**: messages render `markdown.comment:*` (NOTREui cards), `markdown.code:*` (Mermaid), `markdown.inline:*`, `timeline.card:<tool>` (interactive `questions.ask` cards, checks, todos, artifacts), `timeline.part:<kind>`, plus inline text/code annotations attached to the next send.
