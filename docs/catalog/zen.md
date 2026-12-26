---
readme: plugins/zen/README.md
---

A phone-only (`<= 767 px`), composable Zen mobile web UI served through `PageRoutes.connected` (`/?zen=1`). Every dock tab (`zen.tabs`), new-thread control (`zen.thread.start`), thread header action (`zen.thread.header`), and settings extension (`zen.settings`) is a standard replaceable plugin slot contribution, while thread timelines continue to render plugin cards, diagrams, and interactive questions.

## Use cases

1. **Supervise and prompt from a phone**: switch across `Threads` (with sort/group), `Projects` (overview, PRs, git history), `Search` (pinned features + live plugin directory), `Usage`, and `Settings` from a compact floating bottom dock and Compose button.
2. **Review changes and annotate inline**: inspect changed files with `Code` / `Files` / `Outline` / `Review` modes, attach line or message annotations to your next prompt, and switch back to the full workspace in one tap.
