/** Words a person reads in capitals, whatever casing an id gave them (`mcp` → MCP, `ai accounts` → AI accounts). */
const acronyms: ReadonlySet<string> = new Set(['ai', 'api', 'cli', 'http', 'id', 'json', 'llm', 'lsp', 'mcp', 'pr', 'ssh', 'tui', 'ui', 'url', 'vcs'])

/** A name built from an id, with its acronyms in capitals (dogfood 2026-12-04 #17: `Mcp`, `Ai accounts enabled`). */
export const withAcronyms = (text: string): string => text.replace(/[A-Za-z]+/gu, word => (acronyms.has(word.toLowerCase()) ? word.toUpperCase() : word))

/**
 * A setting's name as a person reads it, from its key's last part: `webmcp.pageActions` → Page actions. `enabled`
 * names its plugin (`budgets.enabled` → Budgets enabled), since alone it says nothing.
 */
export const settingLabel = (key: string): string => {
  const parts = key.split('.')
  const last = parts.at(-1) ?? key
  const named = last === 'enabled' && parts.length > 1 ? `${parts.at(-2) ?? ''} enabled` : last
  const words = named
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/[-_]+/gu, ' ')
    .trim()
    .toLowerCase()
  return words === '' ? key : withAcronyms(`${words.charAt(0).toUpperCase()}${words.slice(1)}`)
}
