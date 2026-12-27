/**
 * Ported from `@dshfiles/optmem-core` (`src/redaction.ts`): the same credential shapes, bearer prefix and
 * `key=value` assignment rule, so a note, a search snippet and a digest never carry a secret the prototype caught.
 * Labels stay stable because a stored note records them (`[REDACTED:api-key]`).
 */
const secretPatterns: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
  { label: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { label: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { label: 'api-key', pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g },
  { label: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { label: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { label: 'aws-key', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: 'google-key', pattern: /\bAIza[0-9A-Za-z_-]{35}/g },
  { label: 'gitlab-token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { label: 'npm-token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
]

/**
 * The kinds of credential whose own shape shows in `text` (`private-key`, `github-token`…), each once. Unlike `redactText`
 * it leaves out the `password: …` assignments and codes, which ordinary source and documentation are full of: a caller
 * refuses on what this finds, it does not rewrite.
 */
export const credentialKindsIn = (text: string): ReadonlyArray<string> =>
  secretPatterns.filter(({ pattern }) => text.search(pattern) >= 0).map(({ label }) => label)

const bearerPattern = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g
const assignmentPattern =
  /\b((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret)["']?\s*[:=]\s*)(["']?)([^\s"',;]{4,})\2/gi

/** Tokenized URLs (`?token=…`, `&key=…`) would otherwise survive as a query string. */
const tokenizedUrlPattern = /([?&#](?:token|access_token|key|api_key|auth|sig|signature)=)[^\s&#"')]+/gi

/**
 * A one-time or verification code named by its label (`verification code 123456`, `one-time code: ABCD-1234`, `code:
 * ABCD-1234`). The label is the anchor: a bare number (`#1234`, `PR 1234`, `pull/1234`) is never a code.
 */
const verificationCodePattern =
  /\b((?:(?:verification|one[- ]?time|device|login|sign[- ]?in|authentication|confirmation|security|recovery|access)\s+(?:code|pin)|(?:code|pin)\s*[:=：])\s*(?:(?:is|[:=：])\s*)?)([A-Za-z0-9]{4,12}(?:-[A-Za-z0-9]{2,8})?|\d{4,12})\b/gi

const escapeRegExp = (literal: string): string => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export interface RedactionResult {
  readonly text: string
  readonly count: number
}

/** Literals shorter than this would redact ordinary words. */
const minRedactionLiteralLength = 6

/**
 * Redacts caller-supplied literals, known credential shapes, bearer tokens, `key=value` assignments and tokenized
 * URLs, and reports how many matches it replaced. Counts are kept so a stored note can say it was redacted.
 */
export const redactText = (text: string, literals: readonly string[] = []): RedactionResult => {
  let count = 0
  const replace = (label: string) => (): string => {
    count++
    return `[REDACTED:${label}]`
  }
  let result = text
  for (const literal of literals) {
    if (literal.length < minRedactionLiteralLength) continue
    result = result.replace(new RegExp(escapeRegExp(literal), 'g'), replace('secret'))
  }
  for (const { label, pattern } of secretPatterns) result = result.replace(pattern, replace(label))
  result = result.replace(bearerPattern, (_match, prefix: string) => {
    count++
    return `${prefix}[REDACTED:bearer]`
  })
  result = result.replace(assignmentPattern, (match, key: string, quote: string, value: string) => {
    if (value.startsWith('[REDACTED:')) return match
    count++
    return `${key}${quote}[REDACTED:secret]${quote}`
  })
  result = result.replace(tokenizedUrlPattern, (_match, prefix: string) => {
    count++
    return `${prefix}[REDACTED]`
  })
  result = result.replace(verificationCodePattern, (match, prefix: string, value: string) => {
    if (value.startsWith('[REDACTED:')) return match
    count++
    return `${prefix}[REDACTED:verification-code]`
  })
  return { text: result, count }
}
