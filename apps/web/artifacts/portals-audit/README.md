# Portals panel: the audit trail and the extend presets

The Portals panel (`apps/web/src/web/views/islands/portals-component.ts`) on the real app, at 1280×900 and 390×844,
light. One thread, one portal on a listening fixture server, opened through the panel's own form; then "Open in browser"
(reaching it through the gateway) and one Extend, so the trail has rows to draw.

| File                     | Viewport | Frame                                                                                                 |
| ------------------------ | -------- | ----------------------------------------------------------------------------------------------------- |
| `01-audit-desktop.png`   | 1280×900 | The Audit tab after `portals.audit`: one row per event, newest first                                  |
| `01-audit-phone.png`     | 390×844  | The same trail on a phone: every row wraps, the tab keeps a 44 px target                              |
| `02-presets-desktop.png` | 1280×900 | The extend confirmation with `+1 h`, `+1 day` disabled, `To the maximum (1 h)`, and the setting named |
| `02-presets-phone.png`   | 390×844  | The same confirmation with its presets wrapped under a phone's thumb                                  |

A row is `<kind> · <participant> · <carrier> · <moment>`: who, the carrier they came in on, and when. It never carries
a ticket — a gateway ticket is single-use and expires in a minute.

Both "presets" frames are taken with `portals.maxTtlSeconds` at 3600 (`config.set` over the page's own transport, then a
close and a reopen so the panel's list read finds it): `+1 day` is past the maximum, so it is disabled and the line under
the row says which setting bounds it and the command that raises it.

## How they were taken

The frames come from driving the running dev app (`apps/web/src/dev.ts` on a scratch home, the scripted model,
`NOTRECODE_WEB_ENABLE=portals,processes`) through the same page helpers the panel's browser test uses
(`apps/web/test/dev-session.ts`), with Chromium at each viewport. The behaviour itself is pinned by
`apps/web/test/portals-audit.effect.test.ts` (the trail, the maximum, the presets) and by
`apps/web/test/portals.system.test.ts` (the panel on the real app, at both viewports).

Gap: refreshing these four files needs a capture run in the system project — the panel's own `*.system.test.ts` writes
`apps/web/artifacts/portals-*.png` and does not open the Audit tab or the presets. Until that test exists, a refresh is
the dev-session run described here.
