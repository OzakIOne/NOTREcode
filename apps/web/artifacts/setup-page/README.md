# Setup page evidence

The full-page first run (`?setup`, `src/web/views/onboarding-component.ts` in its page layout) at 1280×800
(`setup-desktop-*`) and 390×844 touch (`setup-phone-*`), one `?setup=<screen>` load per file.

1. `01-welcome`, `07-done`: captured from a scratch instance (`node verification/src/scratch/main.ts up`:
   scripted model, no provider key, fresh home) with Playwright.
2. `03-accounts`, `03b-accounts-added`, `05-plugins`: written by
   `test/accounts.system.test.ts` (`NOTRECODE_SCREENSHOTS=1`, owner round 37) on a scratch machine with a Codex login,
   two Claude homes DSH signed in (one signed out), a Copilot row that cannot come along, the agent runtimes on and one
   API-key account: the found checklist with its one Add N accounts press, the accounts as per-provider cards, and the
   recommended plugins with one Enable N and continue action. The phone pass finds the accounts already added, so it has no
   `03-accounts`.

3. `02-theme`, `06-explain`: written by `test/setup-r37.system.test.ts` (`NOTRECODE_SCREENSHOTS=1`, owner round 37's
   second pass) on a scratch instance: the scheme cards then every theme as a card drawing its own still picture
   (Animated marked), and the first task, Explain this repo, with its one button when no account is connected.

Also driven live in the same session: → moved welcome to theme and wrote `?setup=theme`, the focus landed on Continue,
Enter pressed it (accounts), and the browser's Back returned to theme.

`settings-setup-{desktop,phone}.png`: Settings › Setup on the same instance (`/?settings=setup`; the phone taps the row),
whose one button opens `?setup`. The first-run card's own `Open setup` link is proven by
`test/onboarding.effect.test.ts`: the scratch home reports every required step done, so it draws no card to capture.
