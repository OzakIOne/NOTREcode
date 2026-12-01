import { Effect } from 'effect'
import type { ShellAction } from '../shell-actions.ts'
import { ShellMessage, type ShellModel } from '../shell/shell-model.ts'
import { WebCommands } from './commands.ts'
import { makeWebUiPage, type WebUiPage } from './controller.ts'
import type { PaletteCommand } from './palette-command.ts'
import { webPlaceOf, webUiSnapshot } from './snapshot.ts'

/**
 * The page's own rows and keys, run the way a WebMCP call is (golden rule 12): a palette row and a key press name one
 * controller command id and the controller applies it -- decoded input, authority, precondition, one record -- instead of
 * calling the action behind it. Loaded with the shell actions' chunk, so the controller and the catalogue stay out of the
 * entry chunk.
 */

/** The page's controller, as the shell builds it once and keeps it. */
export class PageController {
  /**
   * The controller over this page's actions: a row, a key and a `page.*` call then write one log and move one revision.
   * Made here, in the actions' chunk, so the catalogue stays out of the entry chunk.
   */
  static make(actions: ReadonlyArray<ShellAction>): WebUiPage {
    return Effect.runSync(
      makeWebUiPage({ commands: () => WebCommands.of(actions), action: name => actions.find(action => action.name === name), messages: ShellMessage }),
    )
  }
}

/**
 * One command, run as a click's: the page's controller sends the Messages the action sends to `dispatch`, which applies
 * them before the controller reads the frame again. The page is the shell's own (`makeWebUiPage`), built once, so a row
 * is one record of the same log a WebMCP call writes. Every step is synchronous once the actions are here, which is why
 * the update can run the page in place: it returns the refusal the palette shows, with its next step, or `''`.
 */
export const runPageCommand = (options: {
  readonly page: WebUiPage
  readonly command: PaletteCommand
  readonly model: () => ShellModel
  readonly dispatch: (messages: ReadonlyArray<ShellMessage>) => void
}): string =>
  Effect.runSync(
    options.page
      .run({
        binding: { model: options.model, url: () => globalThis.location.href, dispatch: messages => Effect.sync(() => options.dispatch(messages)) },
        id: options.command.id,
        input: options.command.input,
        caller: { _tag: 'human' },
      })
      .pipe(
        Effect.as(''),
        Effect.catchTag('UiCommandRefused', refused => Effect.succeed(`${refused.message} ${refused.hint}`)),
      ),
  )

/** The command a key press runs on this frame (`WebCommands.key`), read from the frame a driver reads; `undefined` for none. */
export const keyCommand = (options: { readonly model: ShellModel; readonly keys: string }): PaletteCommand | undefined => {
  const binding = WebCommands.key(webUiSnapshot(options.model, webPlaceOf(globalThis.location.href), 0), options.keys)
  return binding === undefined ? undefined : { id: binding.command, input: {} }
}
