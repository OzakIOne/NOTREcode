import { Schema } from 'effect'

/**
 * What a person typed in Add a machine…, kept by the new-thread page while the popover is closed so the next open
 * restores it. Its own module so the page's model names it without loading the lazy popover.
 */
export const AddMachineDraft = Schema.Struct({ address: Schema.String, code: Schema.String, name: Schema.String })
export type AddMachineDraft = typeof AddMachineDraft.Type

export const emptyMachineDraft: AddMachineDraft = { address: '', code: '', name: '' }
