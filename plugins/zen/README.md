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
  - **Review** (`zen.tab.review`, `requires: ['reviews.list']`) — waiting reviews with preview/diff/decision actions and calm empty state.
  - **PRs** (`zen.tab.prs`, `requires: ['prSteward.list']`) — stewarded pull requests (`Open` / `All`), detail view, and **Work on PR**.
  - **Search** (`zen.tab.search`) — live pinned features, categorized directory discovered from `pageRegistry.kinds()`, unified thread/feature/project search, and never-empty draft fallback.
  - **Usage** (`zen.tab.usage`, `requires: ['usage.dashboard']`) — `Limits` | `Tokens` | `Cost` views.
  - **Settings** (`zen.tab.settings`) — Theme (`System` / `Light` / `Dark`), dynamic show/hide switches generated from live contributed slot items, `zen.settings` extension slot, and **Open Full workspace**.
- **`zen.thread.start`** — inline new-thread controls (`zen.start.fleet`, `zen.start.model`, `zen.start.workspace`), each auto-shown only while its operations are served.
- **`zen.thread.header`** — optional thread header actions (`zen.header.diff` for the mobile **Changes** code reader with `Code` / `Files` / `Outline` / `Review`, `Viewed` state, and line annotations; `zen.header.preview` for the live **Preview** pane).
- **Zero lost plugin features in threads**: messages render `markdown.comment:*` (NOTREui cards), `markdown.code:*` (Mermaid), `markdown.inline:*`, `timeline.card:<tool>` (interactive `questions.ask` cards, checks, todos, artifacts), `timeline.part:<kind>`, plus inline text/code annotations attached to the next send.

## Verification & Screenshots (`390x844`)

- **Scenes**: [`ui/scenes.ts`](ui/scenes.ts) declares the sandbox scenes (`zen-empty`, `zen-loading`, `zen-error`, `zen-populated`, `zen-phone`).
- **System tests**:
  - `plugins/zen/test/zen-phone.system.test.ts` — verifies Zen mounts without loading `docklayout`, every dock tab opens with `>= 44x44 px` touch targets and zero horizontal overflow, new thread + send works against the test kernel, switching to Full preserves `?thread=` and `localStorage`, and 1280 px desktop falls back to Full.
  - `plugins/zen/test/zen-captures.system.test.ts` — reproducible capture suite; run with `NOTRECODE_SCREENSHOTS=1 NOTRECODE_HEAVY_QUEUE=off pnpm exec vitest run --project system plugins/zen/test/zen-captures.system.test.ts` to refresh every `390x844` capture below.
- **67-screen reference coverage matrix**: [`docs/coverage.md`](docs/coverage.md).

### Zen mode (`/?zen=1`, 390x844)

- Threads list: [`artifacts/zen-01-threads.webp`](artifacts/zen-01-threads.webp)
- Projects list: [`artifacts/zen-02-projects.webp`](artifacts/zen-02-projects.webp)
- Project detail: [`artifacts/zen-03-project-detail.webp`](artifacts/zen-03-project-detail.webp)
- New thread with pickers: [`artifacts/zen-04-new-thread.webp`](artifacts/zen-04-new-thread.webp)
- Thread chat (dark): [`artifacts/zen-05-chat-dark.webp`](artifacts/zen-05-chat-dark.webp)
- Thread chat (light): [`artifacts/zen-06-chat-light.webp`](artifacts/zen-06-chat-light.webp)
- Search tab: [`artifacts/zen-07-search.webp`](artifacts/zen-07-search.webp)
- Review tab: [`artifacts/zen-08-review.webp`](artifacts/zen-08-review.webp)
- Pull requests tab: [`artifacts/zen-09-prs.webp`](artifacts/zen-09-prs.webp)
- Usage / Quota tab: [`artifacts/zen-10-usage.webp`](artifacts/zen-10-usage.webp)
- Settings tab: [`artifacts/zen-11-settings.webp`](artifacts/zen-11-settings.webp)
- Code reader / diff: [`artifacts/zen-12-code-reader.webp`](artifacts/zen-12-code-reader.webp)
- Empty state — no preview server: [`artifacts/zen-13-empty-no-preview.webp`](artifacts/zen-13-empty-no-preview.webp)
- Empty state — nothing to review: [`artifacts/zen-14-empty-nothing-to-review.webp`](artifacts/zen-14-empty-nothing-to-review.webp)
- Empty state — quota full during thread: [`artifacts/zen-15-empty-quota-full.webp`](artifacts/zen-15-empty-quota-full.webp)

### Full mobile shell (`/?full=1`, 390x844)

- Thread view: [`artifacts/full-01-thread.webp`](artifacts/full-01-thread.webp)
- More drawer open with Zen row: [`artifacts/full-02-more-drawer.webp`](artifacts/full-02-more-drawer.webp)
- Phone nav (Threads list): [`artifacts/full-03-phone-nav.webp`](artifacts/full-03-phone-nav.webp)
