# Browser engine artifacts (`web/browser-engines`)

Evidence for ledger rows AT4, RL3 and SR2 ([plans/17-verification-debt.md](../../../plans/17-verification-debt.md)):
the web tests that carried those claims launched `chromium` and nothing else, so the real-clipboard paste, the relay's
pairing handshake and the replay page under a finger were Chromium-only evidence. `apps/web/test/dev-session.ts` now
launches `NOTRECODE_BROWSER=chromium|webkit|firefox` (Chromium when unset), and the periodic check `web/browser-engines`
reruns the three files on WebKit and Firefox, one engine × file per row.

## The runs

```sh
# The check, once the lead registers it in verification/src/checks/index.ts:
node verification/src/main.ts --only web/browser-engines --out verification/artifacts/browser-engines
# This bundle was recorded the same way through `Periodic.run({ checks: [browserEngines] })`, because that index is the
# lead's file and does not carry the check yet; the report shape and the code path are the runner's own.
```

|                    |                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------- |
| Result             | 1 check passed, 0 failed, 0 skipped (`2026-11-30.json`, `2026-11-30.md`)           |
| Check duration     | 38.9 s for six runs (the runner's cap is 300 s)                                    |
| Started / finished | 2026-11-30T11:32:16.860Z → 11:33:00Z                                               |
| Host               | `darwin arm64`, Apple silicon (M-series), macOS 26.5.1; node 24.21.0, vitest 5.1.1 |
| Engines            | Playwright 1.65.1: WebKit 27.2 (`webkit-2388`), Firefox 159.0 (`firefox-1572`)     |
| Commit             | branch `gv49-browser-engines`, the commit that adds this bundle                    |

`runs.log` is the six commands' own output, recorded at 11:33 UTC on the same host, commit and engines: one block per
engine × file, ANSI escapes stripped, the vitest progress lines kept and the rest dropped.

| Engine  | File                                           | Ledger | Result   |
| ------- | ---------------------------------------------- | ------ | -------- |
| WebKit  | `apps/web/test/clipboard-image.system.test.ts` | AT4    | 1 passed |
| WebKit  | `apps/web/test/relay-pair.system.test.ts`      | RL3    | 1 passed |
| WebKit  | `apps/web/test/replay-phone.system.test.ts`    | SR2    | 1 passed |
| Firefox | `apps/web/test/clipboard-image.system.test.ts` | AT4    | 1 passed |
| Firefox | `apps/web/test/relay-pair.system.test.ts`      | RL3    | 1 passed |
| Firefox | `apps/web/test/replay-phone.system.test.ts`    | SR2    | 1 passed |

## What each row now has

- **AT4** — a PNG written to the engine's real clipboard with `navigator.clipboard.write` pastes into the composer with
  the real paste key, and the chip, the artifact the turn sends and the timeline thumbnail are the browser's.
- **RL3** — the pairing page completes the relay handshake in the page: **X25519 and Ed25519 in WebCrypto both exist in
  WebKit 27.2 and Firefox 159** (probed directly, then proved by the pairing), so the failure this row anticipated —
  "a WebKit failure because WebCrypto lacks X25519/Ed25519" — did not happen on these versions. The app then lists
  threads over `relays://` from the paired phone page.
- **SR2** — the replay page at 390×844 with a real touch screen (`hasTouch`, `isMobile`): play, pause, step, the last
  frame disabling Play and Next, `Copy` handing the archive to a paste, and the file-picker path.

## The clipboard is the engine's, not one API

Measured on this host before the tests were changed (Playwright 1.65.1, headless, `localhost`):

| Engine   | `grantPermissions(['clipboard-read','clipboard-write'])` | `navigator.clipboard.write` of a PNG | `navigator.clipboard.read()` |
| -------- | -------------------------------------------------------- | ------------------------------------ | ---------------------------- |
| Chromium | granted                                                  | works                                | works                        |
| Firefox  | throws `Unknown permission: clipboard-read`              | works, no grant needed               | works                        |
| WebKit   | throws `Unknown permission: clipboard-write`             | works, no grant needed               | refused by the user agent    |

So the grant is Chromium's alone (`grantClipboard` in `clipboard-image.system.test.ts`, and the same ternary in
`replay-phone.system.test.ts`), Firefox and WebKit are never asked for a permission they do not have, and on WebKit the
paste — not a read-back — is what proves the write landed. Asking anyway failed SR2 on both engines on unchanged code
(`browserContext.grantPermissions: Unknown permission: clipboard-write`), which is what sent the grant into the two
tests.

## What this does not prove

- **iOS Safari**, still `(c)` on AT4: WebKit's Playwright build is the desktop engine, and the iPhone profile here is a
  viewport and a touch screen, not Safari on a phone.
- **Chromium is still Chromium**: its own run of these files is the `system` project's, not this check's. The check adds
  the other two engines, it does not re-prove the default.
- **Screenshots per engine** were not captured: `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/`, which this bundle
  does not carry, and the committed reference screenshots stay Chromium's.
- Only these three files run on the other engines. The rest of `apps/web/test` still launches Chromium (WebMCP flags,
  `--host-resolver-rules`, OPFS probes are Chromium's own).

## The trap this cost a run

The check's first recorded run failed all six rows with "exited 0 but reported no passing test" while the same six
commands passed by hand: vitest colourises its summary even through a pipe, so `Tests <n> passed` never matched
([`runs/fault-sweep`](../runs-fault-sweep/README.md) hit the same trap and could only note it). The check now strips the
escapes (`plain` in `verification/src/checks/browser-engines.ts`) and
`verification/test/browser-engines-check.test.ts` pins it with a coloured fixture.
