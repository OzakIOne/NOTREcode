import type { DialogBody, DialogHost } from '@notrecode/ui-control/dialog'
import { Effect } from 'effect'

/**
 * A yes/no a person answers in the page dialog, as the message the asking view handles next: `yes` once they confirm,
 * `no` for Cancel, Escape or a dialog the page closed, and `busy` with the host's words when another question is open.
 */
export const askPerson = <M>(
  dialogs: DialogHost,
  options: {
    readonly plugin: string
    readonly title: string
    readonly body?: DialogBody
    readonly confirmLabel: string
    readonly tone: 'primary' | 'danger'
    readonly yes: M
    readonly no: M
    readonly busy: (message: string) => M
  },
): Effect.Effect<M> => {
  const question = { plugin: options.plugin, title: options.title, confirmLabel: options.confirmLabel, tone: options.tone }
  return dialogs.confirm(options.body === undefined ? question : { ...question, body: options.body }).pipe(
    Effect.map(confirmed => (confirmed ? options.yes : options.no)),
    Effect.catch(busy => Effect.succeed(options.busy(`${busy.message}: ${busy.hint}.`))),
  )
}
