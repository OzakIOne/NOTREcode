import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Option, Schema } from 'effect'
import { buildZenUrl, readInitialThreadId, writeStoredMode } from './zen-mode-pref.ts'

/**
 * The rail foot's Zen mode launcher: a compact icon button on the desktop rail and a full named row in the phone's
 * More sheet. A press saves this device's Zen preference and opens the distraction-free page on the current thread,
 * preserving unrelated address parameters.
 */

const LauncherMessage = UiSchema.TaggedEnum({
  Configured: { compact: Schema.Boolean },
  Pressed: {},
  Entered: {},
})

class Configure extends Command.Service<Configure>()('zen-launcher/Configure', { args: {}, success: LauncherMessage }) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.serviceOption(IslandParams),
      params => () =>
        Effect.succeed(
          LauncherMessage.Configured({
            compact: Option.match(params, {
              onNone: () => true,
              onSome: value => value.compact !== 'false',
            }),
          }),
        ),
    ),
  )
}

const openZen = (): void => {
  writeStoredMode('zen')
  if (typeof globalThis.location === 'undefined') return
  const search = globalThis.location.search
  const url = buildZenUrl({ search, threadId: readInitialThreadId(search) })
  try {
    globalThis.location.assign(url)
  } catch {
    return
  }
}

class EnterZen extends Command.Service<EnterZen>()('zen-launcher/EnterZen', { args: {}, success: LauncherMessage }) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.sync(openZen).pipe(Effect.as(LauncherMessage.Entered()))))
}

const styles = {
  host: css.class({ display: 'contents' }),
  rail: css.class({ justifyContent: 'center' }),
  menuRow: css.class({ flex: 1, minWidth: 0, justifyContent: 'flex-start', gap: 2 }),
}

const Model = Schema.Struct({
  compact: Schema.NullOr(Schema.Boolean),
})

const Def = Html.component({ name: 'ZenLauncher', model: Model, message: LauncherMessage, events: IslandEvents })

const ZenLauncherNoDeps = Def.make({
  init: $ => $.set({ compact: null }).run(Configure.make()),
  update: {
    Configured: ($, { compact }) => $.evolve({ compact }),
    Pressed: $ => $.run(EnterZen.make()),
    Entered: $ => $,
  },
  view: (h, model) => {
    if (model.compact === null) return h.span.attr('hidden', '')
    const glyph = h.span.attr('aria-hidden', 'true').class(iconMasks.chat)
    const button = h.button.attr('type', 'button').attr('id', 'zen-mode').attr('data-tip', 'Zen mode').on('click', LauncherMessage.Pressed())
    return h.span
      .class(styles.host)
      .children(
        model.compact
          ? button.attr('aria-label', 'Zen mode').attr('data-tip-side', 'right').class(buttonClasses.iconHeader, styles.rail).children(glyph)
          : button.class(buttonClasses.ghost, styles.menuRow).children(glyph, 'Zen mode'),
      )
  },
})

/** Each placement (rail, phone menu) reads its own params (`local`). */
const ZenLauncher = ZenLauncherNoDeps.pipe(Component.provide([Configure.layer, EnterZen.layer], { local: true }))

export default { component: ZenLauncher, events: IslandEvents } satisfies IslandModule
