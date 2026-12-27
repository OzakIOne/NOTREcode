import { Schema } from 'effect'

/**
 * The thread list's order: newest first (the default), Needs you first (the rows waiting on the person or failed above
 * the rest, newest first within each), oldest first, by title, or by who started it (multiplayer M77: the reader's own
 * threads first, then each other creator by name, newest first within each).
 */
export const ThreadSort = Schema.Literals(['recent', 'oldest', 'title', 'title-desc', 'creator', 'needs-you'])
export type ThreadSort = typeof ThreadSort.Type
