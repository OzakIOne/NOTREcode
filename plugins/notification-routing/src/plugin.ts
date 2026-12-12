import { DecisionCallers } from '@maocode/runtime-contracts/decision-advice'
import { CallerGrant, contribute, CurrentInvocation, definePlugin, type Invocation, Kernel, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { reportHealth } from '@maocode/observability/health'
import { migrate, type Migration } from '@maocode/storage'
import { contributeUi } from '@maocode/runtime-contracts/ui'
import type { NotificationSeverity } from '@maocode/runtime-contracts/notifications'
import { Clock, Effect, Option, Ref, Result, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  inAppChannel,
  NotificationSelectors,
  type NotificationAudienceUnsupported,
  type NotificationKindInfo,
  type NotificationRecipient,
  NotificationSettingDenied,
  NotificationSettingInvalid,
  notificationsMute,
  notificationsPreferences,
  notificationsSendTest,
  notificationsSetPreference,
  notificationsSetQuietHours,
  notificationsUnmute,
  notifyRoute,
  type PreferencesView,
  type QuietHours,
  type RouteChannelDecision,
  RoutingStorageFailure,
  type RouteOutcome,
  type RouteRequest,
  type SentTest,
  type UrgencyAdvice,
} from './contracts.ts'
import { makePreferencesStore, migrations, type Principal, PreferenceRules } from './preferences-store.ts'
import { notificationRulesSection } from './ui-metadata.ts'
import { QuietHoursWindow } from './quiet-hours.ts'

export interface NotificationRoutingOptions {
  /** The channels this installation can dispatch to. Default `['in-app']`: the record a person reads, nothing external. */
  readonly channels?: ReadonlyArray<string> | undefined
  /** The severities that interrupt a quiet window unless the person's own preference says otherwise. Default `['blocking']`. */
  readonly breakthrough?: ReadonlyArray<NotificationSeverity> | undefined
  /**
   * `off` (default) decides quiet hours by severity alone. `decide` asks a judge — the `decide.ask` seam, by operation
   * id — whether a notification held back by quiet hours is urgent, records the answer on the route decision and orders
   * the in-app row first. The judge's advice is an opinion: it may break a window only where the person set
   * `quietHours.breakthroughByAdvice`, never a mute or a channel preference. It spends one judge call per kind and
   * subject per window, so it stays off until a measurement shows it pays.
   */
  readonly urgencyAdvice?: 'off' | 'decide' | undefined
  /**
   * Trusted resolvers for the Owner, Team and Thread audiences (composed from the members and team plugins). Absent,
   * those audiences answer `Unsupported`: an audience is a selector, never a broadcast.
   */
  readonly resolveAudience?:
    | ((input: {
        readonly request: RouteRequest
        readonly invocation: Invocation
      }) => Effect.Effect<ReadonlyArray<NotificationRecipient>, NotificationAudienceUnsupported, Kernel>)
    | undefined
  /** How many recipients one event may fan out to. Default 200. */
  readonly maxRecipients?: number | undefined
  /** The kinds this installation's producers declared, in the order a settings surface lists them. Default none. */
  readonly kinds?: ReadonlyArray<NotificationKindInfo> | undefined
}

const defaultChannels: ReadonlyArray<string> = [inAppChannel]
const defaultBreakthrough: ReadonlyArray<NotificationSeverity> = ['blocking']
const defaultMaxRecipients = 200

/** The judge seam, reached by id: this plugin depends on no decide package, only on the operation being loaded. */
const decideAsk = 'decide.ask'

const urgencyQuestion = 'Is this notification urgent enough to interrupt the person during their quiet hours?'

const urgencyCriteria =
  'Urgent means the person has to act before their quiet window closes: something they own is failing now, a blocking decision waits on them, or their silence stops somebody else. A status update, a routine completion, a progress report, or a repeat of an event already routed is not urgent.'

/** How long one advice holds for one kind and subject: a burst of the same event asks the judge once. */
const adviceCacheMillis = 5 * 60_000

/** Only a readable verdict, reason and author count: an answer in any other shape is an abstention, never an urgent. */
const JudgeAnswer = Schema.Struct({ verdict: Schema.Literals(['pass', 'fail']), reason: Schema.String, decidedBy: Schema.String })
const decodeJudgeAnswer = Schema.decodeUnknownOption(JudgeAnswer)

/**
 * The advice permission is a column on the window row it narrows, so re-saving quiet hours keeps the person's answer
 * about advice instead of dropping it with the times.
 */
const advicePermissionMigration: Migration = {
  id: '002-notification-routing-advice',
  run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
    Effect.asVoid(sql`ALTER TABLE notification_routing_quiet_hours ADD COLUMN breakthrough_by_advice INTEGER`),
  ),
}

const principalOf = (recipient: NotificationRecipient): Principal => ({ participant: recipient.id, installation: recipient.installation })

const denied = (message: string, hint: string): RouteOutcome => ({ _tag: 'Denied', message, hint })

const invalid = (field: string, message: string, hint: string) => new NotificationSettingInvalid({ field, message, hint })

/**
 * The routing and policy adapter: it resolves an event's audience to concrete recipients and answers, per recipient and
 * channel, whether that channel may deliver now. It owns the person's settings too — preferences, mutes, a device that
 * cannot use a channel, quiet hours — read through `effect/sql`, so the same plugin runs on SQLite, D1 and a Durable
 * Object.
 *
 * It implements no channel and imports no inbox: a dispatcher asks, then delivers through its own seam. Routing is
 * in-process only — a transport caller may not enumerate recipients — and every setting belongs to the calling person,
 * scoped to `(participant, installation)`, with no parameter that could name somebody else.
 */
export const notificationRoutingPlugin = (options: NotificationRoutingOptions = {}) =>
  definePlugin({
    id: 'notification-routing',
    version: '0.1.0',
    operations: [
      notifyRoute,
      notificationsPreferences,
      notificationsSetPreference,
      notificationsSetQuietHours,
      notificationsMute,
      notificationsUnmute,
      notificationsSendTest,
    ],
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'notification-routing', migrations: [...migrations, advicePermissionMigration] })
      const store = makePreferencesStore({ sql })
      const channels = options.channels ?? defaultChannels
      const knownChannels = new Set(channels)
      const breakthrough = options.breakthrough ?? defaultBreakthrough
      const maxRecipients = options.maxRecipients ?? defaultMaxRecipients
      const urgencyAdvice = options.urgencyAdvice ?? 'off'
      const kinds = options.kinds ?? []
      /** Every kind no narrower rule names first, then each declared kind: the rows a settings surface draws. */
      const listedKinds = ['*', ...kinds.map(kind => kind.id)]
      const adviceCache = yield* Ref.make(new Map<string, { readonly advice: UrgencyAdvice; readonly at: number }>())

      const callerPrincipal = (invocation: Invocation): Principal => ({
        participant: invocation.participant.id,
        installation: invocation.participant.installation ?? null,
      })

      /** A storage failure with the recovery path a person can act on, never a bare driver message. */
      const storageFailure =
        (what: string) =>
        (error: unknown): RoutingStorageFailure =>
          new RoutingStorageFailure({
            message: `${what}: ${error instanceof Error ? error.message.slice(0, 400) : String(error)}`,
            hint: 'Check that the SQLite database under NOTRECODE_HOME is writable, then retry; the notification itself is unaffected.',
          })

      /** The devices whose stored window lets the judge's advice break through; the account row reads as `''`. */
      const adviceDevices = (principal: Principal) =>
        sql`SELECT device FROM notification_routing_quiet_hours
          WHERE participant = ${principal.participant} AND installation = ${principal.installation ?? ''} AND breakthrough_by_advice = 1`.pipe(
          Effect.flatMap(rows => Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ device: Schema.String })))(rows)),
          Effect.map(rows => new Set(rows.map(row => row.device))),
          Effect.mapError(storageFailure('quiet hours could not be read')),
          Effect.withSpan('notification routing read advice permission'),
        )

      /** Everything the calling person's settings read back, and nothing of anybody else's. */
      const viewFor = (principal: Principal): Effect.Effect<PreferencesView, RoutingStorageFailure> =>
        Effect.gen(function* () {
          const rules = yield* store.rules(principal)
          const windows = yield* store.quietWindows(principal)
          const allowed = yield* adviceDevices(principal)
          const effective = listedKinds.flatMap(kind =>
            channels.map(channel => ({ kind, channel, ...PreferenceRules.decide({ rules, kind, subject: undefined, channel, device: undefined }) })),
          )
          return {
            channels: [...channels],
            kinds: kinds.map(kind => ({ id: kind.id, title: kind.title, severity: kind.severity })),
            effective,
            urgencyAdvice,
            rules: rules.map(rule => ({ ...rule })),
            quietWindows: windows.map(window => ({
              // The flag lives beside the window, so the settings read as the person saved them.
              quiet: allowed.has(window.device ?? '') ? { ...window.quiet, breakthroughByAdvice: true } : window.quiet,
              device: window.device,
              updatedAt: window.updatedAt,
            })),
          }
        })

      /**
       * The device row a setting may write. A local caller may write the account row and any of its own device rows; a
       * transport caller (a paired device, an MCP session) may only narrow its own device, because nothing yet says
       * which person a device belongs to.
       */
      const writableDevice = (invocation: Invocation, device: string | undefined): Effect.Effect<string | null, NotificationSettingDenied> =>
        Effect.gen(function* () {
          const grant = yield* CallerGrant
          if (grant === undefined) return device ?? null
          if (device !== undefined && device === invocation.participant.installation) return device
          return yield* Effect.fail(
            new NotificationSettingDenied({
              message: 'a paired device can only write a setting scoped to its own device',
              hint: `Pass device: "${invocation.participant.installation ?? '<this device>'}" for this device's own row, or change the account setting from the machine that owns it.`,
            }),
          )
        })

      /** Who one event reaches: an explicit participant or the caller resolves here; every other audience needs a resolver. */
      const audienceOf = (request: RouteRequest, invocation: Invocation): Effect.Effect<ReadonlyArray<NotificationRecipient>, RouteOutcome, Kernel> =>
        Effect.gen(function* () {
          if (request.audience._tag === 'Participant')
            return [{ id: request.audience.participant, kind: 'human', installation: invocation.participant.installation ?? null }]
          if (request.audience._tag === 'Caller') {
            const caller = invocation.participant
            return [{ id: caller.id, kind: caller.kind, installation: caller.installation ?? null }]
          }
          const resolver = options.resolveAudience
          if (resolver === undefined)
            return yield* Effect.fail<RouteOutcome>({
              _tag: 'Unsupported',
              audience: request.audience._tag,
              message: `no ${request.audience._tag} resolver is configured, so this event reaches nobody here`,
              hint: 'Compose the members (or team) notification audience resolver into the routing plugin; an audience is a selector, never a broadcast.',
            })
          return yield* resolver({ request, invocation }).pipe(
            Effect.mapError(error => ({ _tag: 'Unsupported', audience: error.audience, message: error.message, hint: error.hint }) satisfies RouteOutcome),
          )
        })

      /** The recipients, in a stable order, or the typed reason the event reaches nobody. */
      const recipientsFor = (request: RouteRequest, invocation: Invocation) =>
        Effect.result(
          Effect.gen(function* () {
            const resolved = yield* audienceOf(request, invocation)
            const unique = new Map(resolved.map(recipient => [`${recipient.id}\u0000${recipient.installation ?? ''}`, recipient]))
            const ordered = [...unique.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([, recipient]) => recipient)
            if (ordered.length > maxRecipients)
              return yield* Effect.fail<RouteOutcome>(
                denied(
                  `this event resolves to ${ordered.length} recipients, over the ${maxRecipients} this installation routes`,
                  'Narrow the audience: address one participant or one thread, or raise maxRecipients with the fan-out measured.',
                ),
              )
            return ordered
          }),
        )

      /**
       * What the judge says about one notification, asked at most once per kind and subject inside a window. A missing
       * implementation, an abstain, a refusal (timeout, budget, an unreadable answer) answers `undefined`, and the
       * quiet-hours rule stands exactly as it would without any advice.
       */
      const adviceFor = (input: RouteRequest, window: QuietHours, now: number) =>
        Effect.gen(function* () {
          const key = `${input.kind}\u0000${input.subject.kind}\u0000${input.subject.id}`
          const cached = (yield* Ref.get(adviceCache)).get(key)
          if (cached !== undefined && now - cached.at < adviceCacheMillis) return cached.advice
          const kernel = yield* Kernel
          if (Option.isNone(yield* Effect.option(kernel.operation(decideAsk)))) return undefined
          const answer = yield* kernel
            .invokeEncoded(decideAsk, {
              question: urgencyQuestion,
              criteria: urgencyCriteria,
              evidence: [
                `kind: ${input.kind}`,
                `severity: ${input.severity}`,
                `subject: ${input.subject.kind} ${input.subject.id}`,
                `quiet window: ${window.zone} ${window.start}-${window.end} (${window.days.join(', ')})`,
              ]
                .join('; ')
                .slice(0, 1_000),
            })
            .pipe(
              Effect.timeoutOption('10 seconds'),
              Effect.catchCause(cause => Effect.logDebug('notification routing: the urgency advice abstained', cause).pipe(Effect.as(Option.none<unknown>()))),
            )
          if (Option.isNone(answer)) return undefined
          const decoded = decodeJudgeAnswer(answer.value)
          if (Option.isNone(decoded)) return undefined
          const advice: UrgencyAdvice = {
            urgency: decoded.value.verdict === 'pass' ? 'urgent' : 'routine',
            reason: decoded.value.reason.slice(0, 4_000),
            decidedBy: decoded.value.decidedBy,
          }
          yield* Ref.update(adviceCache, entries => new Map(entries).set(key, { advice, at: now }))
          return advice
        }).pipe(Effect.withSpan('notification routing urgency advice', { attributes: { kind: input.kind } }))

      const route = (input: RouteRequest): Effect.Effect<RouteOutcome, RoutingStorageFailure, Kernel> =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          // A transport caller (a paired device, an MCP session) must not enumerate recipients or read their decisions.
          if ((yield* CallerGrant) !== undefined)
            return denied(
              'a transport caller cannot route a notification',
              'Raise the event through its producer (NotificationKinds.publish), or let the delivery coordinator route it in-process.',
            )
          const resolved = yield* recipientsFor(input, invocation)
          if (Result.isFailure(resolved)) return resolved.failure
          const now = yield* Clock.currentTimeMillis
          const requested = input.channels ?? channels
          /** Everything that decides one recipient's channels, read once so the judge can be asked once for the whole event. */
          const settings = yield* Effect.forEach(
            resolved.success,
            recipient =>
              Effect.gen(function* () {
                const principal = principalOf(recipient)
                const rules = yield* store.rules(principal)
                const window = PreferenceRules.quietWindow({ records: yield* store.quietWindows(principal), device: input.device })
                const quiet = window !== undefined && QuietHoursWindow.active({ quiet: window.quiet, at: now })
                const breaks =
                  window === undefined ? breakthrough.includes(input.severity) : (window.quiet.breakthrough ?? breakthrough.includes(input.severity))
                // Only a window the person opened to advice may be broken by one; read only when it could matter.
                const adviceBreaks = quiet && window !== undefined ? (yield* adviceDevices(principal)).has(window.device ?? '') : false
                return { recipient, rules, window: window?.quiet, quiet, breaks, adviceBreaks }
              }),
            { concurrency: 'unbounded' },
          )
          const quietSettings = settings.find(entry => entry.quiet && entry.window !== undefined)
          // One question per notification, asked only when quiet hours actually hold something back.
          const advice =
            urgencyAdvice === 'decide' && quietSettings !== undefined && quietSettings.window !== undefined
              ? yield* adviceFor(input, quietSettings.window, now)
              : undefined
          const recipients = settings.map(entry => {
            const decided = requested.map((channel): RouteChannelDecision => {
              // A channel this installation has no adapter for cannot deliver, whatever the rules say.
              if (!knownChannels.has(channel)) return { channel, decision: 'suppress', reason: 'permission' }
              const preference = PreferenceRules.decide({ rules: entry.rules, kind: input.kind, subject: input.subject, channel, device: input.device })
              if (preference.decision !== 'enabled') return { channel, decision: 'suppress', reason: preference.reason }
              // The in-app row is the record a person reads later, so quiet hours silence interruptions only.
              if (!entry.quiet || channel === inAppChannel) return { channel, decision: 'deliver', reason: preference.reason }
              if (entry.breaks) return { channel, decision: 'deliver', reason: 'breakthrough' }
              // The advice is an opinion, so it breaks only a window the person opened to it; a mute returned above and stands.
              if (entry.adviceBreaks && advice?.urgency === 'urgent') return { channel, decision: 'deliver', reason: 'advice' }
              return { channel, decision: 'suppress', reason: 'quiet-hours' }
            })
            // For an urgent notification the row the person reads comes first, ahead of the interruption that woke them.
            const ordered =
              entry.quiet && advice?.urgency === 'urgent'
                ? [...decided].sort((left, right) => Number(right.channel === inAppChannel) - Number(left.channel === inAppChannel))
                : decided
            return advice === undefined ? { participant: entry.recipient, channels: ordered } : { participant: entry.recipient, channels: ordered, advice }
          })
          return { _tag: 'Routed', recipients } satisfies RouteOutcome
        }).pipe(Effect.withSpan('notification routing route', { attributes: { kind: input.kind, audience: input.audience._tag } }))

      /** A selector a rule stores, refused when it could never match. */
      const kindSelector = (kind: string): Effect.Effect<string, NotificationSettingInvalid> =>
        NotificationSelectors.kind(kind)
          ? Effect.succeed(kind)
          : Effect.fail(
              invalid('kind', `"${kind}" is not a kind selector`, 'Use "*" for every kind, a namespace like "runs.*", or one kind like "runs.failed".'),
            )

      const setPreference = (input: {
        readonly kind: string
        readonly channel: string
        readonly decision: 'enabled' | 'muted' | 'unavailable'
        readonly subject?: typeof notificationsSetPreference.input.Type.subject
        readonly device?: string | undefined
      }) =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const principal = callerPrincipal(invocation)
          yield* kindSelector(input.kind)
          if (!NotificationSelectors.channel(input.channel))
            return yield* Effect.fail(
              invalid('channel', `"${input.channel}" is not a channel selector`, 'Use "*" for every channel, or one channel id such as "desktop".'),
            )
          // The in-app row is the record, not an interruption: muting it would lose the notification instead of silencing it.
          if (input.channel === inAppChannel && input.decision === 'muted')
            return yield* Effect.fail(
              invalid(
                'channel',
                'the in-app record cannot be muted',
                'Mute the kind or the subject instead: the row stays readable and the interruptions stop.',
              ),
            )
          const device = yield* writableDevice(invocation, input.device)
          yield* store.saveRule({
            principal,
            rule: { kind: input.kind, subject: input.subject ?? null, channel: input.channel, decision: input.decision, device },
            at: yield* Clock.currentTimeMillis,
          })
          return yield* viewFor(principal)
        }).pipe(Effect.withSpan('notification routing set preference'))

      const setQuietHours = (input: { readonly quiet: typeof notificationsSetQuietHours.input.Type.quiet; readonly device?: string | undefined }) =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const principal = callerPrincipal(invocation)
          if (input.quiet !== null) {
            yield* QuietHoursWindow.assertZone(input.quiet.zone)
            if (input.quiet.start === input.quiet.end)
              return yield* Effect.fail(
                invalid(
                  'quiet',
                  'a quiet window that starts where it ends covers no time',
                  'Set different start and end wall times; to silence a whole day, mute the kind with notifications.mute.',
                ),
              )
            if (input.quiet.days.length === 0)
              return yield* Effect.fail(invalid('quiet', 'a quiet window with no weekday never applies', 'Select at least one weekday the window opens on.'))
          }
          const device = yield* writableDevice(invocation, input.device)
          yield* store.saveQuiet({ principal, quiet: input.quiet, device, at: yield* Clock.currentTimeMillis })
          // The advice permission rides on the same row, so saving the window's times keeps the person's answer about it.
          if (input.quiet !== null)
            yield* sql`UPDATE notification_routing_quiet_hours SET breakthrough_by_advice = ${input.quiet.breakthroughByAdvice === true ? 1 : 0}
              WHERE participant = ${principal.participant} AND installation = ${principal.installation ?? ''} AND device = ${device ?? ''}`.pipe(
              Effect.asVoid,
              Effect.mapError(storageFailure('quiet hours could not store the advice permission')),
            )
          return yield* viewFor(principal)
        }).pipe(Effect.withSpan('notification routing set quiet hours'))

      const muteSelector = (input: { readonly kind?: string | undefined; readonly subject?: typeof notificationsMute.input.Type.subject }) =>
        Effect.gen(function* () {
          if (input.kind === undefined && input.subject === undefined)
            return yield* Effect.fail(
              invalid('kind', 'a mute needs a kind or a subject', 'Pass kind: "runs.failed" (or "runs.*"), or subject: { kind, id } to mute one item.'),
            )
          const kind = input.kind ?? '*'
          yield* kindSelector(kind)
          return { kind, subject: input.subject ?? null }
        })

      return [
        DecisionCallers.declare({
          plugin: 'notification-routing',
          callers: [{ id: 'urgency', operation: 'notify.route', question: urgencyQuestion, active: urgencyAdvice === 'decide' }],
        }),
        contribute(notifyRoute).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            route(input).pipe(
              // A receiver that could not read the rows reports it, with the recovery path, instead of routing blind.
              Effect.catchTag('RoutingStorageFailure', error =>
                Effect.andThen(
                  reportHealth({ source: 'notification.routing', problem: `routing could not read preferences: ${error.message}`, hint: error.hint }),
                  Effect.succeed<RouteOutcome>({ _tag: 'Failed', message: `${error.message} ${error.hint}` }),
                ),
              ),
            ),
        }),
        contribute(notificationsPreferences).impl({
          name: 'sqlite',
          strength: 'default',
          run: () => Effect.flatMap(CurrentInvocation, invocation => viewFor(callerPrincipal(invocation))),
        }),
        contribute(notificationsSetPreference).impl({ name: 'sqlite', strength: 'default', run: setPreference }),
        contribute(notificationsSetQuietHours).impl({ name: 'sqlite', strength: 'default', run: setQuietHours }),
        contribute(notificationsMute).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const principal = callerPrincipal(invocation)
              const selector = yield* muteSelector(input)
              const device = yield* writableDevice(invocation, input.device)
              yield* store.saveRule({
                principal,
                rule: { ...selector, channel: '*', decision: 'muted', device },
                at: yield* Clock.currentTimeMillis,
              })
              return yield* viewFor(principal)
            }),
        }),
        contribute(notificationsUnmute).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const principal = callerPrincipal(invocation)
              const selector = yield* muteSelector(input)
              const device = yield* writableDevice(invocation, input.device)
              yield* store.clearMute({ principal, ...selector, device })
              return yield* viewFor(principal)
            }),
        }),
        /**
         * The settings surface's test notice: the channels one row has switched on decide its route, and it goes through
         * `notifications.send`, so it lands in the inbox (marked as a test by its source) and a desktop notice fires
         * through the real delivery plugins.
         */
        contribute(notificationsSendTest).impl({
          name: 'sqlite',
          strength: 'default',
          run: (input): Effect.Effect<SentTest, RoutingStorageFailure, Kernel> =>
            Effect.gen(function* () {
              const invocation = yield* CurrentInvocation
              const principal = callerPrincipal(invocation)
              const rules = yield* store.rules(principal)
              const kind = input.kind ?? '*'
              const enabled = channels.filter(
                channel => PreferenceRules.decide({ rules, kind, subject: undefined, channel, device: undefined }).decision === 'enabled',
              )
              const inboxChannels = enabled.flatMap(channel =>
                channel === inAppChannel ? ['inApp'] : channel === 'desktop' || channel === 'push' ? [channel] : [],
              )
              const title = kind === '*' ? 'Test notification: every kind' : `Test notification: ${kinds.find(each => each.id === kind)?.title ?? kind}`
              const kernel = yield* Kernel
              yield* kernel
                .invokeEncoded('notifications.send', {
                  participant: {
                    id: invocation.participant.id,
                    kind: invocation.participant.kind,
                    installation: invocation.participant.installation ?? null,
                  },
                  title,
                  body: 'This is a test notice from Settings › Notification rules. Nothing else happened.',
                  source: { kind: 'test', id: `${kind}:${yield* Clock.currentTimeMillis}` },
                  route: { category: 'test', channels: inboxChannels.length === 0 ? ['inApp'] : inboxChannels, sound: null },
                })
                .pipe(
                  // The real path's own refusal becomes the routing error the settings surface shows, never a raw wiring tag.
                  Effect.mapError(
                    () =>
                      new RoutingStorageFailure({
                        message: 'the test notice could not be recorded: the inbox refused it',
                        hint: 'Enable the inbox plugin (plugins.builtin.inbox), then send the test again.',
                      }),
                  ),
                )
              return { kind, title, channels: enabled }
            }),
        }),
        contributeUi({ plugin: 'notification-routing', entries: [notificationRulesSection] }),
        // Optional, like every exposure: the router loads without the MCP plugin and exposes its tools once it is there.
        whenLoaded(
          exposeTools({
            name: 'notification-routing',
            entries: [
              {
                _tag: 'Internal',
                operation: notifyRoute.id,
                reason:
                  'The delivery coordinator asks it in-process for one event; a transport caller must not enumerate recipients or read their preference decisions.',
              },
              { _tag: 'Tool', operation: notificationsPreferences.id },
              { _tag: 'Tool', operation: notificationsSetPreference.id },
              { _tag: 'Tool', operation: notificationsSetQuietHours.id },
              { _tag: 'Tool', operation: notificationsMute.id },
              { _tag: 'Tool', operation: notificationsUnmute.id },
              {
                _tag: 'Tool',
                operation: notificationsSendTest.id,
                render: {
                  _tag: 'Text',
                  lines: ['test notice sent for {kind}', '{title}', 'channels {channels|join:,|default:in-app only: every channel is off for that row}'],
                },
              },
            ],
          }),
        ),
      ]
    }),
  })
