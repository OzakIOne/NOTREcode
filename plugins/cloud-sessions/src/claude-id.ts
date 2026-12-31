/** A Claude Code cloud session id: `session_…` or `cse_…`, with letters, digits, `_` and `-` only. */
const sessionId = /^(?:session|cse)_[A-Za-z0-9_-]+$/u

/**
 * The provider's id of a Claude Code cloud session, from the id itself or its `claude.ai/code/<id>` link, with or without
 * the scheme and a query or fragment. Null for anything else: another host, a sign-in in the link, a flag-like text, a
 * space or a shell character. The id goes into argv later, so only the strict shape gets through.
 */
export const parseClaudeSession = (input: string): string | null => {
  const text = input.trim()
  if (sessionId.test(text)) return text

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`
  let link: URL
  try {
    link = new URL(withScheme)
  } catch {
    return null
  }
  if ((link.protocol !== 'https:' && link.protocol !== 'http:') || link.hostname !== 'claude.ai' || link.username !== '' || link.password !== '') return null

  const path = /^\/code\/([^/]+)$/u.exec(link.pathname)
  const id = path?.[1]

  return id !== undefined && sessionId.test(id) ? id : null
}
