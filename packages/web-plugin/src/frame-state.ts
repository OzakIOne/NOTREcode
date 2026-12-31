import { sharedPanelsKinds } from '@notrecode/runtime-contracts/shared-panels'
import { Effect, Option, type Scope, Stream } from 'effect'
import { KernelClient } from './client.ts'
import type { PageStatePort } from './sandboxed-page.ts'
import { openSharedPanel } from './shared-panel.ts'
import { openStatePort } from './state-port.ts'

/** What a plugin's sandboxed panel keeps its values in: the port its frame speaks to, and the one line under it. */
export interface FrameState {
  readonly port: PageStatePort
  /** The line to draw under the frame, null while there is nothing to tell. */
  readonly notice: Stream.Stream<string | null>
}

/** Which shared panel, as the host names it from the frame's declaration and its panel's params, never from a message. */
export interface FrameStateAt {
  /** The thread the panel is open for (its `threadId`); absent when it was opened from nowhere. */
  readonly thread: string | undefined
  readonly kind: string
  readonly id: string
  /** The plugin the frame belongs to: it may share only a kind that plugin declared. */
  readonly plugin: string
}

const withoutScripts = 'Changes here are not saved: the panel’s scripts could not run. Reload the page to try again.'

/** A port that answers nothing, and the line that says why. */
const refused = (line: string): FrameState => ({
  port: { attach: () => ({ receive: () => undefined, detach: () => undefined }), withoutScripts: () => undefined },
  notice: Stream.succeed(line),
})

/**
 * Opens the shared panel a plugin's sandboxed panel declared (`shared` on its frame source). The kind must be one the
 * frame's own plugin declared with `sharePanel`, and the panel must be open for a thread: otherwise no value reaches the
 * frame and the line says what to do.
 */
export const openFrameState = Effect.fnUntraced(function* (at: FrameStateAt): Effect.fn.Return<FrameState, never, KernelClient | Scope.Scope> {
  if (at.thread === undefined) return refused('Changes here are not saved: this panel keeps its values in a thread. Open it from a thread.')
  const client = yield* KernelClient
  const kinds = yield* client.invoke(sharedPanelsKinds, {}).pipe(Effect.option)
  if (Option.isNone(kinds)) return refused('Changes here are not saved: the list of shared panels could not be read. Reload the page to try again.')
  const declared = kinds.value.find(kind => kind.kind === at.kind)
  if (declared === undefined)
    return refused(`Changes here are not saved: no plugin declares the shared panel ${at.kind}. Turn ${at.plugin} on again, or ask its author to declare it.`)
  if (declared.plugin !== at.plugin)
    return refused(
      `Changes here are not saved: the shared panel ${at.kind} belongs to ${declared.plugin}. Ask the author of ${at.plugin} to declare a kind of its own.`,
    )
  const panel = yield* openSharedPanel({ thread: at.thread, kind: at.kind, id: at.id })
  const state = yield* openStatePort(panel)

  return {
    port: state.port,
    notice: panel.notice.pipe(
      Stream.zipLatestWith(state.scriptsRun, (notice, run) => (run ? (notice?.text ?? null) : withoutScripts)),
      Stream.changesWith((one, two) => one === two),
    ),
  }
})
