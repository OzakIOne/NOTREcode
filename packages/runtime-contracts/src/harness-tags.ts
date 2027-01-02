/**
 * Escapes the opening `<` of harness reminder tags so untrusted text cannot forge a `<system-reminder>` block.
 *
 * One function for every writer of a child's words: the loop's own reminder block (`plugins/agent-loop`) and
 * delegation's `Subagent result` message (`plugins/delegation`) quote a subagent's result the same way in both places.
 */
export const escapeHarnessTags = (text: string) => text.replaceAll(/<(?=\/?system-reminder\b)/gi, '&lt;')
