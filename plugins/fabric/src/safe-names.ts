/** Names an agent or a tool reads by itself when it works near them. */
const readByAgents = /^(?:agents|claude|gemini|qwen|copilot-instructions|skill)(?:\.[\w-]+)*\.(?:md|mdc)$/iu

/** A name for a file from outside: what is wrong with it, or the name it is saved under. */
export type SafeName = { readonly _tag: 'Unsafe'; readonly why: string } | { readonly _tag: 'Safe'; readonly savedAs: string }

const unsafe = (why: string): SafeName => ({ _tag: 'Unsafe', why })

/**
 * A path that stays inside the folder it is written to, on every system. A name with a leading dot is saved as `dot-…`
 * and an agent's instruction file as `….txt`: a `.git` or `.claude` folder can start programs, and `AGENTS.md` would be
 * read as rules, just by being there.
 */
export const safeName = (path: string): SafeName => {
  if (path === '' || path.length > 1_000) return unsafe('is empty or too long')
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) return unsafe('has invisible characters')
  if (/[\\:*?"<>|]/u.test(path)) return unsafe('has characters some systems treat as a path or refuse')
  if (path.startsWith('/')) return unsafe('is an absolute path')
  const segments = path.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return unsafe('leaves its folder or has an empty part')
    if (new TextEncoder().encode(segment).byteLength > 200) return unsafe('has a part that is too long')
    if (/[. ]$/u.test(segment)) return unsafe('has a part that ends in a dot or a space')
    if (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(segment)) return unsafe('is a reserved device name')
  }
  const saved = segments.map(segment => (segment.startsWith('.') ? `dot-${segment.slice(1)}` : segment)).join('/')
  return { _tag: 'Safe', savedAs: readByAgents.test(segments.at(-1) ?? '') ? `${saved}.txt` : saved }
}

/** The key under which two names are one file on a disk that ignores case and accents' spelling. */
const sameOnDisk = (path: string) => path.normalize('NFC').toLowerCase()

/** The first name that would overwrite another, or that is a file where another needs a folder. */
export const firstClash = (paths: ReadonlyArray<string>): string | undefined => {
  const files = new Set<string>()
  for (const path of paths) {
    const key = sameOnDisk(path)
    if (files.has(key)) return path
    files.add(key)
  }
  return paths.find(path => {
    const parts = sameOnDisk(path).split('/')
    return parts.some((_, index) => index > 0 && files.has(parts.slice(0, index).join('/')))
  })
}
