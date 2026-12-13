# Settings › Secrets — evidence

Captured 2026-12-05 on one scripted scratch instance (`node verification/src/scratch/main.ts up --evidence
verification/evidence/secrets-settings`); no provider, no tokens, no `~/.notrecode`. The earlier list shots
(`secrets-settings-*`, `secrets-times-*`) drew the list this table replaced and were removed with it.

Fixture: `secret-stores.writeTo` = `file`; four demo keys stored with `printf %s <demo> | notre secrets set <ALIAS>`
(`BRAVE_API_KEY`, `GH_APPROVE_TOKEN`, `OPENCODE_GO_MANU`, `VAPID`); the scratch project's `.notrecode/config.json`
references `secret:GH_APPROVE_TOKEN`, a home profile `work` references `secret:OPENCODE_GO_MANU`; the folder is
registered with `notre projects add`. For the reveal shot the scratch token was made the installation's owner token
(`server.tokens[0].token` = `secret:SERVER_OWNER`, mapped to the scratch token's variable): the scratch's own
`WEB_DEV_TOKEN` is not the owner, so `secrets.reveal` refuses it, as it refuses any non-owner credential.

| File                                | Viewport   | Actions (after `--phone-tap Menu` on the phone)                               | `--expect`                 |
| ----------------------------------- | ---------- | ----------------------------------------------------------------------------- | -------------------------- |
| `secrets-table-{desktop,phone}.png` | 1280 / 390 | `--select '#open-settings'`, `--role 'tab:Secrets'`                           | `BRAVE_API_KEY`            |
| `secrets-project-desktop.png`       | 1280       | the same, then the project menu, the scratch project, and the Project scope   | `GH_APPROVE_TOKEN`         |
| `secrets-reveal-desktop.png`        | 1280       | the same as the table, then `--select '[data-secret-reveal="BRAVE_API_KEY"]'` | `demo-BRAVE_API_KEY-value` |

Proven by tests, not shots: the 15 s auto-hide, Copy (never draws the value), a paired server's read-only list and the
field picker (`plugins/secret-stores/test/secrets.effect.test.ts`, `secret-picker.effect.test.ts`); refusing an agent and a paired
device (`secrets-catalog.test.ts`). Light only; no picker or paired-server screenshot.
