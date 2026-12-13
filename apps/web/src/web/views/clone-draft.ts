import { Schema } from 'effect'

/**
 * What a person typed in Clone a repository…, kept by the new-thread page while its popover is closed so the next open
 * restores it. Its own module so the page's model names it without loading the lazy popover.
 */
export const CloneDraft = Schema.Struct({ source: Schema.String, destination: Schema.String })
export type CloneDraft = typeof CloneDraft.Type

export const emptyCloneDraft: CloneDraft = { source: '', destination: '' }
