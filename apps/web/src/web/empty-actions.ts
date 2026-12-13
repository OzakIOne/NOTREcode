import { Schema } from 'effect'

/**
 * The model changes behind the empty views' one next action (VISION §2.15), as data: `plugins-body.ts` emits an
 * OutMessage, and `main.ts` places these handlers on them. They are structural and named here,
 * outside the shell's own composition, so a test proves the change without booting the page.
 */

/** The request the shell's subscription turns into a layout command: an empty thread id is the new-thread page. */
export const ThreadPanelRequest = Schema.Struct({ threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean, panel: Schema.String })

/**
 * What the empty new-thread page draws for setup: the card, one line naming the command only the host can run, or
 * nothing. `remote` says the page came from another machine.
 */
export interface OnboardingGate {
  readonly threadId: string
  readonly remote: boolean
}

/** What an empty view's one action does to the shell model. */
export class EmptyActions {
  /**
   * What the empty page draws for setup. The first-run checklist belongs to the machine that runs the installation:
   * its steps (`Trust this project`, `Connect a model`) are that machine's own shell work, so a page served on
   * 127.0.0.1 keeps the card (the documented way in, quickstart) and a page reached from another machine gets one line
   * naming `notre setup` on the host instead (QA remote #6).
   */
  static readonly setupPrompt = (options: OnboardingGate): 'card' | 'host' | 'none' => {
    if (options.threadId !== '') return 'none'
    return options.remote ? 'host' : 'card'
  }
}
