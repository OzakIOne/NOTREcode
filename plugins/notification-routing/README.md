# @notrecode/notification-routing

Who a notification reaches, and which channel may interrupt them now. A neutral router for the delivery seam: it resolves
an event's audience to concrete recipients and answers, per recipient and channel, `deliver` or `suppress` with the
reason. It implements no channel and imports no inbox, so the center, a push adapter, an OS notifier or a third-party
dispatcher can all ask the same question, and a producer never depends on any of them.

Part of the notification center work ([plan](../../plans/work/notifications.v2026-11-27.md)); chunk A froze the neutral
producer contract in `@notrecode/runtime-contracts/notifications`.

## What it provides

| Entry                                               | Exports                                                                                                         |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `@notrecode/notification-routing`                   | `notificationRoutingPlugin(options?)`, `NotificationRoutingOptions`                                             |
| `@notrecode/notification-routing/contracts`         | `notify.route`, the settings operations, their Schemas and errors, `routeNotification` (the `NoAdapter` helper) |
| `@notrecode/notification-routing/quiet-hours`       | `quietMoment`, `quietAt`, `assertKnownZone`: the pure window math                                               |
| `@notrecode/notification-routing/preferences-store` | `makePreferencesStore`, `resolveDecision`, `quietWindowFor`, `migrations`                                       |

## Operations

| Operation                     | Kind     | Exposure | What                                                                                                                       |
| ----------------------------- | -------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `notify.route`                | query    | Internal | One event → each recipient's effective decision per channel; the dispatcher calls it in-process                            |
| `notifications.preferences`   | query    | Tool     | The caller's rules and quiet windows, the installed channels, the declared kinds, each kind's effective answer per channel |
| `notifications.setPreference` | mutation | Tool     | One rule: a kind selector, a channel selector, a decision, optionally one subject or one device                            |
| `notifications.setQuietHours` | mutation | Tool     | The person's quiet window, or `quiet: null` to clear it                                                                    |
| `notifications.mute`          | mutation | Tool     | Silence one kind or one subject for the caller                                                                             |
| `notifications.unmute`        | mutation | Tool     | Undo that mute                                                                                                             |

`notify.route` takes the audience, the kind, the severity, the subject, the channels to decide and an optional device.
It carries no body and no payload, so a routing answer cannot leak content to a channel.

## How a decision is made

1. **Audience.** `Participant` and `Caller` resolve locally, with the installation the caller belongs to. `Owner`,
   `Team` and `Thread` go to the composed resolver: the runtime built-in passes one that asks the
   `notifications.audience` seam, which members wraps for Owner, Thread, Participant and Caller and team wraps for
   Team (from the signed roster); a third roster plugin wraps it for its own audience. Without a resolver, or when
   none decides the audience, the answer is `Unsupported` with the recovery path, never a broadcast or a guessed
   owner.
2. **Precedence.** The most specific stored rule wins: subject, then device, then exact kind, namespace wildcard, exact
   channel, then the newest write. A `*` channel rule is about interruptions, so it never covers the in-app record.
3. **Permission.** A channel a device reports as `unavailable` (OS or browser permission refused) suppresses whatever
   else says, and a channel this installation has no adapter for suppresses too: availability is a fact, not a
   preference.
4. **Quiet hours.** Inside the person's window every interruption channel is held back while the in-app row still
   arrives. `blocking` breaks through by default (the installation's policy), and `breakthrough: false` on the person's
   own window opts out of that. A window may run overnight — `22:00`–`07:00` opened Wednesday is quiet until Thursday
   morning — and reads the local wall clock in the zone the person chose, so a DST change that deletes an hour leaves
   that hour simply not quiet while both passes of a repeated hour are quiet.
5. **Urgency advice (`urgencyAdvice: 'decide'`, off by default).** When a notification is actually held back by quiet
   hours, the router asks a judge once — `decide.ask`, by operation id, so no decide package is a dependency — "is this
   urgent enough to interrupt?", with the kind, the severity, the subject and the window as evidence and no body. The
   answer is recorded on the route decision (`advice: { urgency, reason, decidedBy }`) and orders the in-app row first.
   It may break the window **only** when the person set `breakthroughByAdvice: true` on that window (reason `advice`);
   otherwise the push stays suppressed with `advice.urgency` still recorded. It never overrides a mute or a channel
   preference, which decide before it. One answer is reused per kind and subject for five minutes, so a burst of the
   same event asks once, and a missing judge, an abstain, a timeout or a budget refusal leaves the rule's own answer
   exactly as it was.
6. **Composition.** A dispatcher asks `notify.route` through the helper, which answers `NoAdapter` when no router is
   registered (one operation lookup, no storage, no render) and `Failed` when the rows could not be read. Delivering is
   the channel adapter's job, after this answer.

## Composition

The runtime loads this plugin as the `notification-routing` built-in (on by default, config `channels`,
`breakthrough`, `urgencyAdvice` and `maxRecipients`) and hands it the composed audience resolver described above; the inbox center
takes the same resolver, through the neutral `AudienceResolver` in its storage contract, so a route and a publish
answer one question about one event. Routing needs no center and no channel: `packages/runtime/test/notification-routing.test.ts`
proves a route resolves with the inbox built-in off, that another receiver plugin can accept the same neutral event
instead of the center, and that an audience nobody decides stays a typed refusal.

## Settings › Notification rules

The plugin's own Settings section (`src/ui/settings.ts`, General), modeled on macOS Focus's schedule and Slack's
notification schedule for quiet hours and on Linear's and GitHub's notification settings for the grid:

1. **Schedule.** A switch turns quiet hours on (every day, 22:00–08:00, in the browser's zone, all visible and editable)
   or off; then the weekdays as one-letter toggles, a from–to pair, the IANA zone, "Blocking notifications break
   through", and "Urgent notifications break through" only when the installation asks a judge (`urgencyAdvice`).
2. **Where notifications reach you.** One row per declared kind by its title, after All notifications (`*`), and one
   checkbox per interruption channel installed here; each box shows the router's effective answer, and a press writes
   one rule for that kind and channel. An installation with the inbox only says so and links the desktop setting.
3. **Muted.** Items muted from their own menu, each with Unmute.

Every control is one write (`notifications.setQuietHours`, `notifications.setPreference`, `notifications.unmute`) whose
answer is the whole view, so the section holds no rule of its own. Scenes: `ui/scenes.ts`; captures:
`apps/web/artifacts/scene-notification-routing-*.png`.

## TUI: /notification-rules

`src/tui/rules.ts` declares the same settings as a TUI screen: quiet hours, then one section per interruption channel
with each kind by its title, then muted items. `q` turns quiet hours on (every day, 22:00–08:00, in this terminal's zone)
or off, `b` flips whether blocking breaks through, `t` flips one kind on one channel, `u` unmutes an item. The web section
and the screen share their wording (`src/settings-text.ts`). Frame: `apps/tui/test/__screens__/flow-notification-rules-*`.

## Authorization

1. Reading or writing a setting always belongs to the calling person: the operations take no participant parameter, so
   naming somebody else is impossible rather than refused, and the rows are scoped to
   `(participant, installation)` — the same participant id on another installation is a different principal.
2. `notify.route` is `Internal`: a transport caller (a paired device, an MCP session, presented as a `CallerGrant`)
   gets `Denied`, because routing would otherwise let a device enumerate recipients and read their decisions.
3. A transport caller may write only a row narrowed to its own device, never the person's account row: nothing yet says
   which person a paired device belongs to, so devices and people are never silently merged.
4. The in-app record cannot be muted, and a mute never hides it: muting stops interruptions, the row stays readable.
5. Fan-out past `maxRecipients` (default 200) is refused with the measured count.

## Storage

Rows live in two tables through `effect/sql`, so the same plugin runs on SQLite, D1 and a Durable Object:
`notification_routing_rules` (participant, installation, device, kind, subject, channel, decision) and
`notification_routing_quiet_hours` (participant, installation, device, plus `breakthrough_by_advice`, the person's
answer about the judge's advice, added by migration `002` beside the window it narrows). Every route call re-reads them, so a dropped
change notification can never leave a stale snapshot deciding to stay silent.

## Options

| Option            | Default        | What                                                                           |
| ----------------- | -------------- | ------------------------------------------------------------------------------ |
| `channels`        | `['in-app']`   | The channels this installation dispatches to                                   |
| `breakthrough`    | `['blocking']` | The severities that interrupt a quiet window unless the person says otherwise  |
| `urgencyAdvice`   | `'off'`        | `'decide'` asks the judge whether a notification held by quiet hours is urgent |
| `resolveAudience` | none           | The Owner/Team/Thread resolver, composed from the members/team plugin          |
| `maxRecipients`   | `200`          | The fan-out bound per event                                                    |
| `kinds`           | none           | The kinds the producers declared (id, title, severity), listed by Settings     |

## Tests

`pnpm exec vitest run plugins/notification-routing/test`
