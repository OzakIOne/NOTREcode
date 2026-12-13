# The first run, round 37: accounts, the model, the relay and the plugins (2026-12-06)

Owner round 37 (items 3–6, r37-img3…7): the setup page's accounts step was a wall of shell commands, CLI timeouts, raw
ids and profile paths; "Pick a default model" was an abstract choice and listed only API-key models after nine DSH
accounts were imported; the relay asked for infrastructure a new installation does not have; and the recommended
plugins had a Turn on button next to a Continue button nobody could tell apart. Earlier flow research:
[setup-onboarding-2026-12-06.md](setup-onboarding-2026-12-06.md) (Raycast and Linear).

## How the questions were asked

1. **ask-rephrased** (round 1, neutral, no default stated): sent at 11:50 to the NOTREcode lead
   (`session-bec16f09…`, correlation `r37-setup-first-run`) because this helper cannot start subagents. The question
   described the need — what a coding-agent harness must ask a new user and in what order, how detected and importable
   accounts read as a checklist, whether a "default model" belongs in a first run, whether a feature that needs
   self-hosted infrastructure does, and which optional plugins deserve an offer with what wording — without our screens.
2. **ask-council** (round 1, no default stated): sent at the same time (correlation `r37-setup-council`) on three
   decisions: the default-model step (drop / reframe / keep), the relay step, and which plugins plus the action wording.
3. **Neither answered** within the session (about 25 minutes, the lead session stayed idle). The web-ux lead then
   decided on the owner's stated defaults; those are **lead decisions, not council results**.
4. **The council ran later through the CLIs** (web-ux lead, about 12:55): GPT Sol 9/10, DeepSeek Flash 8/10; no Opus
   seat. Both agree with the lead's defaults; their answers, as they came, are below.

## Council answers (as they came)

### GPT Sol (9/10)

1. **First run.** Verify browser or CLI access to the runner and detect signed-in CLIs on that host. Ask the user to
   **Use an existing CLI**, **Import from another harness**, or **Connect an account**. Preview imports and reauthorize
   where needed. Once one account is ready, select a repo or folder. In the CLI, suggest the current repo. Offer
   **Explain this repo** as a first read-only task. Defer extra accounts, tool approvals, and the full plugin catalog
   until needed.
2. **Model choice.** Skip the required default-model step. Start with the chosen CLI's default or a recommended model
   for that account. In the session picker, group models under named accounts with their access type, such as **Work ·
   Claude Code subscription** or **Personal · Anthropic API**. Show the active account and model beside the prompt.
   Make account switches explicit.
3. **Relay.** Defer until the user chooses **Connect a phone**. Then guide relay deployment, check reachability, and
   pair the device.
4. **Plugins.** After the first useful result, show 3–5 recommendations. Give each one concrete benefit and list the
   access it requires. Start with boxes unchecked. Use **Enable 2 selected plugins** to apply the selection and **Skip
   plugins** to move on. Mirror those choices in the CLI.
5. **Patterns to copy.** GitHub CLI for browser sign-in handoff, VS Code for recommended extensions, and Tailscale for
   adding a device. **One idea worth adding.** Give the first response a small receipt showing which host ran it, which
   account handled it, and the actual model when reported.

### DeepSeek Flash (8/10)

1. **Order:** detect official CLIs and sign in through their own auth (never paste API keys); import accounts from
   another harness if found; name workspace; choose per-account default model; one smoke test that proves a request
   works. Defer plugins, relay, routing rules, teammates, advanced config.
2. Per-account default useful; single global "default model" not. Accounts bind credentials, so choice is scoped.
   Frame: "each account has models — pick its default; harness picks account by task." Show a routing default ("when
   unsure, use X"), changeable later. Never re-ask at every turn.
3. Relay: no. It needs hosting, TLS, port, auth. Defer to a card after the first successful run: "Remote access — set
   up later." First run must end with a working local agent, not a failing tunnel.
4. Shortlist 4–6, one-line why each, unchecked or clearly pre-checked. Wording must encode state: button reads
   "Enable 3 plugins and continue", link reads "Skip — keep them off". Never "Continue" over hidden pre-checks. Show
   count changing live.
5. Copy: Claude Code (auth-first, no keys), Vercel (single progress rail), Raycast (sane defaults, zero config), Stripe
   (verify with real request). Idea most miss: **resumable onboarding**: save state, allow "finish later", detect a
   returning user, re-run the smoke test. Second: the import step should preview _what_ it imports before committing.

### What changed from them

1. Plugins start unticked; the buttons read "Enable N plugin(s) and continue" (live count, disabled at none) and
   "Skip — keep them off". Done in this round.
2. The import previews what it imports (the found checklist, by name) before one press: already so.
3. Disagreement left open: both seats say **no global default-model step** (per-account defaults, the picker grouping
   models under named accounts). The lead's reframe keeps one step, "the model new threads start with", over every
   connected account's route; its choices are already per account (each subscription on its CLI's own model). Moving
   to per-account defaults is a follow-up for the owner to decide.
4. Follow-ups, not built: the order (a first read-only "Explain this repo" smoke test, plugins after the first
   result), resumable onboarding with the smoke test re-run on return, and a receipt on the first answer naming the
   host, account and model.

## References studied

1. **dshfiles onboarding** (`~/dev/dshfiles/plugins/@dshfiles/onboarding`, `docs/screenshots/setup-wizard.png`): the
   first run is three steps — Account, Project, First task — in a non-modal card; no model pick, no relay, no plugin
   step (plugins come as packs on Getting started, each behind a preview).
2. **dshfiles AI accounts** (`@dshfiles/ai-accounts`, `account-group.tsx`, `reference-dashboard-settings.png`,
   `quick-account-setup.png`): one card per account in a rail — provider tile, the account's own name, one line,
   status dot (words only when unhealthy) — and Add account as a grid of provider cards, then "Connect <provider>".
3. **Raycast** _(recall, and the earlier note)_: the recommended extensions are toggle rows, on by default, and the
   screen has one Continue that keeps what is toggled.
4. **Cursor / Zed / Claude Desktop** _(recall)_: none asks for a "default model" on first run; the model is a picker
   in the composer that remembers the last pick.

## Element table

| Element                        | Best at                     | notrecode before                                    | Verdict                                                                                    |
| ------------------------------ | --------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Account rows                   | DSH AI accounts rail        | one row per account with quota bars and shell lines | copy: `AccountParts.accountCard`, grouped by provider, details behind Sign in / Details    |
| Account names                  | DSH (names given by people) | profile notes and route slugs as names              | copy: `AccountNames.readable` (provider + what the id tells apart), notes never names      |
| Detected + importable accounts | Raycast's toggle list       | two banners, an all-or-nothing review of ids/paths  | adapt: one "Found on this machine" checklist, ticked by default, one Add N accounts press  |
| Rows that cannot come along    | —                           | "N stays in DSH" with ids                           | keep folded: "N can't be imported", name + reason + the command                            |
| Add an account                 | DSH provider grid           | a row of Add buttons and a provider/alias form      | reuse: the AI accounts panel's own Add account dialog (one system)                         |
| Default model                  | none ask it                 | abstract pick over API models only                  | reframe (lead): "The model new threads start with", every connected route, change any time |
| Relay in first run             | dshfiles: absent            | a required screen asking for a wss:// address       | drop (lead): `firstRun: false`; Discover's Enable and pairing ask it                       |
| Recommended plugins action     | Raycast                     | Turn on + Continue                                  | adapt (lead): checkboxes, one primary "Enable N and continue", Skip enables none           |
| Step screens                   | Linear, Raycast             | in-body action + Continue                           | adapt: one primary per screen that answers the step and moves on                           |

## Decisions

| Decision                                                                                                      | Who                                                         | Status                                                                      |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| Accounts step: DSH per-provider cards, readable names, commands behind Details, import checklist              | owner (brief)                                               | done                                                                        |
| The default-model step becomes the model new threads start with, from every connected account                 | web-ux lead                                                 | done                                                                        |
| Imported accounts' routes appear there (bug: subscriptions vanished once another agent was default)           | owner (brief)                                               | done                                                                        |
| The relay leaves the first run; pairing and Discover's Enable ask it                                          | web-ux lead (owner default)                                 | done                                                                        |
| Recommended plugins: unticked checkboxes, one primary "Enable N plugins and continue", "Skip — keep them off" | web-ux lead + council                                       | done                                                                        |
| Which plugins to recommend                                                                                    | council: 3–5, each with its benefit and the access it needs | unchanged: `plugins.recommended` decides; showing the access is a follow-up |

## Left open

1. A subscription start runs its CLI's own default model: listing each subscription model needs a catalog read (one
   CLI start per profile, up to 5 s each), which the composer's picker already does on open. A start per model would
   read the recorded catalog only.
2. The council's "no global default-model step" (above) against the lead's reframe: the owner's call.
