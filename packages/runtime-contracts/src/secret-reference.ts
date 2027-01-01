import { Record, Schema } from 'effect'

/**
 * The JSON Schema `format` a `secret:ALIAS` reference carries, so a settings form (web, TUI) knows a field holds a
 * reference without guessing from the setting's name: Effect's pattern checks do not reach the JSON Schema.
 */
export const secretReferenceFormat = 'secret-ref'

/** `secret:ALIAS`: a reference resolved by `Secrets` on the server side. The value never appears in config. */
export const SecretReference = Schema.String.check(
  Schema.isPattern(/^secret:[A-Za-z0-9_]+$/, { message: 'expected a secret reference such as "secret:CLI_TOKEN" (letters, digits, underscores)' }),
).annotate({ format: secretReferenceFormat })

const secretReference = /^secret:[A-Za-z0-9_]+$/
const secretReferenceInside = /secret:([A-Za-z0-9_]+)/g
const environmentName = /^[A-Z][A-Z0-9_]*$/

/** Shapes of a credential pasted where a reference belongs: provider key prefixes, JWTs, long opaque strings. */
const credentialShape = /^(sk-|sk_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|AIza|glpat-|eyJ[A-Za-z0-9_-]{8,}\.)|^[A-Za-z0-9+/_=-]{40,}$/

/** Field names that hold credentials. Their string values must be `secret:ALIAS` references. */
const credentialField = /(token|secret|password|passwd|apikey|api_key|credential|private_?key)$/i

/**
 * Replaces anything that looks like a credential with a `secret:` placeholder and reports where. Config files only hold
 * references by Schema, so this is the fail-closed backstop for a value that slipped through (an untyped plugin config).
 */
const isJsonObject = (value: Schema.Json): value is Schema.JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)

const redactSecrets = (value: Schema.Json, at: string, redacted: Array<string>, field = ''): Schema.Json => {
  if (typeof value === 'string') {
    // An environment variable name (`secrets.CLI_TOKEN: "MY_TOKEN_VAR"`) names where a secret lives; it is not one.
    if (secretReference.test(value) || environmentName.test(value)) return value
    if (credentialShape.test(value) || (field !== '' && credentialField.test(field))) {
      redacted.push(at)
      return `secret:REDACTED_${(field === '' ? 'VALUE' : field).replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}`
    }
    return value
  }
  if (Array.isArray(value)) return value.map((item, index) => redactSecrets(item, `${at}[${index}]`, redacted, field))
  if (isJsonObject(value)) return Record.map(value, (item, key) => redactSecrets(item, `${at}.${key}`, redacted, key))
  return value
}

/** Every `secret:ALIAS` alias a value references, sorted and unique. */
const secretAliases = (values: ReadonlyArray<Schema.Json>): ReadonlyArray<string> =>
  [...new Set(values.flatMap(value => [...JSON.stringify(value).matchAll(secretReferenceInside)].map(match => match[1] ?? '')))]
    .filter(alias => alias !== '')
    .sort()

/** Secrets leave an installation only as `secret:ALIAS` references. */
export class SecretReferences {
  static readonly redact = redactSecrets
  static readonly aliases = secretAliases
}
