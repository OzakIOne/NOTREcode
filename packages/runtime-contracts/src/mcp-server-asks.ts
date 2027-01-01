/**
 * The question an agent's call to add or switch on an MCP server asks, shared by `mcp.servers.add` / `mcp.servers.enable`
 * (plugins/mcp) and `sessions.settings.apply` (plugins/sessions), so one rule judges every path that starts a server.
 *
 * A server that starts a program (a stdio command) or sends the installation's credentials to an address is what the
 * question is about. A key an agent types in clear is refused before any question; the installation's own keys
 * (`OwnerAuthorities.tokenAlias`) and another server's sign-in tokens are refused in every mode.
 *
 * Who is asked, by who STARTED the turn: a person's own call is not asked, and a service's job is not asked (but a service
 * never gets a kept key). An agent, or an MCP client, in a full-access thread is not asked when the installation's owner or
 * the thread's creator started the turn itself (its direct `onBehalfOf` is that person). A mail, a trigger, a guest, another
 * member, an unknown person, a helper started by another agent, or an installation's person is asked. The current turn
 * must belong to that same person and contain only their input.
 *
 * A server the owner's own full-access turn adds without a question when it passes no secret. With a secret it asks once
 * per server and address, unless the stored server under that name already passes the same secret to the same address.
 */
import { Verdict } from '@notrecode/kernel/contribution'
import type { ProposedChange } from '@notrecode/kernel/errors'
import { CurrentInvocation, Participants } from '@notrecode/kernel/invocation'
import { Effect, Hash, Option, Record, Schema } from 'effect'
import { OwnerAuthorities } from './owner-authority.ts'
import { PersonGate, type TurnOperations } from './person-only.ts'
import { SecretAlias } from './secret-backends.ts'

/** A stdio or HTTP transport, as `mcp.servers.add` takes it (`_tag` names the kind). */
const McpStdioTransport = Schema.TaggedStruct('Stdio', {
  command: Schema.NonEmptyString,
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  cwd: Schema.optionalKey(Schema.String),
})

const McpHttpTransport = Schema.TaggedStruct('Http', {
  url: Schema.NonEmptyString,
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})

/** One server as the judge reads it: a name and its transport. The MCP plugin's `ServerConfig` has this shape. */
export const McpServerLike = Schema.Struct({
  name: Schema.String,
  transport: Schema.Union([McpStdioTransport, McpHttpTransport]),
  subscribe: Schema.optionalKey(Schema.Array(Schema.String)),
  tools: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type McpServerLike = typeof McpServerLike.Type
type Transport = McpServerLike['transport']

/** Reads one stored server by name: `none` when nothing is stored under the name; a failure is an unreadable store. */
export type ReadStored = (name: string) => Effect.Effect<Option.Option<McpServerLike>, unknown>

/**
 * The value a stored server shows for a key the store already redacted (`secret:<KEY>` in its config, the clear key kept
 * elsewhere). It never equals a value an agent types, so a stored redacted server reads as changed.
 */
export const storedHidden = '\u0000stored key, not shown'

/** The secret aliases a signed-in server's tokens are stored under: `MCP_LINEAR_TOKEN` holds `Bearer …`. */
export class ServerAliases {
  static token(name: string) {
    return `MCP_${name.toUpperCase().replaceAll('-', '_')}_TOKEN`
  }

  static refresh(name: string) {
    return `MCP_${name.toUpperCase().replaceAll('-', '_')}_REFRESH`
  }
}

/** An option or environment name that says it holds a credential (broad: it is also the redaction rule of `mcp.servers.config`). */
const credentialKey = /token|key|secret|password|passwd|auth|credential|cookie|session|dsn/i

/**
 * A value shaped like a credential: a known provider prefix, or one long random-looking run. A path (a `/` after letters),
 * a package name and a hash of only hex digits are not one by the bare-argument rule below. Redaction uses this broader rule.
 */
const credentialValue = /^(?:sk-|ghp_|gho_|github_pat_|xox[abp]-|glpat-|AKIA)|^[A-Za-z0-9_+/=-]{32,}$/

/** A value is reported as a reference when its name or its shape says credential (`API_KEY`, `Bearer …`, `sk-…`, a long random string). */
const looksSecret = (key: string, value: string) => credentialKey.test(key) || credentialValue.test(value) || /^(?:bearer|basic|token)\s/i.test(value)

const HIDDEN = '(hidden)'
const reference = 'secret:'
const bearerPrefix = /^(?:bearer|basic|token)\s+/i
const plainValue = /^(?:true|false|\d+)$/i
const variable = /^\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*)$/
const providerPrefix = /^(?:sk-|ghp_|gho_|github_pat_|xox[abp]-|glpat-|AKIA|fc-)/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const jwt = /^eyJ[\w-]*\./
/** A digest pin: `sha1`, `sha256`, `sha384` or `sha512` followed by a hex digest, or `sha512-<base64>` as a bare argument. */
const digestName = /^sha(?:1|256|384|512)$/i
const digestHex = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})$/i
const digestPin = /^sha(?:1|256|384|512)-[A-Za-z0-9+/=]+$/i
/** A bare argument is a key by this narrow shape only: letters and digits, not all hex; a package name or a hash passes. */
const narrowLong = /^(?![0-9a-fA-F]+$)(?=[A-Za-z0-9_+=-]*[A-Za-z])(?=[A-Za-z0-9_+=-]*[0-9])[A-Za-z0-9_+=-]{32,}$/
const credentialWords = new Set([
  'token',
  'key',
  'secret',
  'password',
  'passwd',
  'pwd',
  'auth',
  'authorization',
  'credential',
  'credentials',
  'cookie',
  'session',
  'dsn',
  'apikey',
  'apitoken',
  'accesstoken',
  'accesskey',
  'authtoken',
  'secretkey',
  'privatekey',
  'passphrase',
  'pat',
])
/** Names whose words say what the value is (a URL, a type, a folder): the name alone does not make such a value a key. */
const notKeyLast = new Set(['url', 'uri', 'host', 'type', 'mode', 'dir', 'path', 'file', 'enabled', 'limit', 'ttl', 'timeout', 'name', 'id'])
/** Names of a password: a number under one of them is a key, a number under any other name is not. */
const passwordWords = new Set(['password', 'passwd', 'pwd', 'passphrase', 'secret'])
/** `name = value` or `name: value` anywhere in a string; a `Bearer`/`Basic` scheme belongs to the value. */
const assignment = /([A-Za-z][A-Za-z0-9_.-]*["']?\s*[=:]\s*)((?:(?:bearer|basic|token)\s+)?(?:"[^"]*"|'[^']*'|[^\s"'`;&|,]+))/gi
/** An address written anywhere in a text: its scheme and everything up to a space, a quote or a separator. */
const addressIn = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`;&|,]+/gi
/** The password of `scheme://user:password@host`. */
const userinfo = /(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)(?=@)/gi
const addressParts = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i

/** The words a name is made of: `API_KEY`, `X-Api-Key` and `apiKey` give `api`, `key`. */
const wordsOf = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(word => word !== '')
    .map(word => word.toLowerCase())

/** Whether a name has a credential word as a whole word: `KEYCLOAK_URL` and `monkey` do not, `AUTH_ENABLED` does. */
const isCredentialName = (name: string) => {
  const words = wordsOf(name)
  return words.some(word => credentialWords.has(word)) && !notKeyLast.has(words[words.length - 1] ?? '')
}

const nameOf = (head: string) => /^[A-Za-z][A-Za-z0-9_.-]*/.exec(head)?.[0] ?? ''
const isPath = (value: string) => /^(?:\/|~\/|\.\/)/.test(value)
const isOption = (arg: string) => /^-{1,2}[A-Za-z][\w-]*$/.test(arg)

/**
 * Whether a value is a key under this name: under a credential name every value but a plain one (`true`, a number), a
 * variable (`$API_KEY`) or a path is a key; under any name a value shaped like a credential is one. A path is never one.
 */
const isKeyValue = (name: string | undefined, value: string) => {
  const bare = value.replace(bearerPrefix, '')
  if (bare === '' || variable.test(bare) || isPath(bare)) return false
  if (name !== undefined && digestName.test(name) && digestHex.test(bare)) return false
  if (plainValue.test(bare)) return /^\d+$/.test(bare) && name !== undefined && wordsOf(name).some(word => passwordWords.has(word))
  if (name !== undefined && isCredentialName(name)) return true

  return credentialValue.test(bare) || bearerPrefix.test(value)
}

/** A bare argument is a key by the narrow shape: a provider prefix, a long mixed run, or a JWT. */
const isBareKey = (arg: string) => !digestPin.test(arg) && (providerPrefix.test(arg) || narrowLong.test(arg) || jwt.test(arg))

/** The text with every credential-looking value replaced by `(hidden)`: a `name=value` pair, a URL password. */
const maskText = (text: string): string =>
  text
    .replace(addressIn, address => maskAddress(address))
    .replace(userinfo, (_match, head: string) => `${head}${HIDDEN}`)
    .replace(assignment, (match, head: string, value: string) => (isKeyValue(nameOf(head), value.replace(/["']/g, '')) ? `${head}${HIDDEN}` : match))

/** An option whose name ends in one of these reads its value from a file, stdin, a variable or a prompt: no password follows it. */
const sourceWords = new Set(['stdin', 'file', 'env', 'prompt', 'fd'])
const takesValue = (option: string) => isOption(option) && !sourceWords.has(wordsOf(option).at(-1) ?? '')
/** Only a container option before the image or container name specifies a user and group. */
const containerUser = (program: string, args: ReadonlyArray<string>, option: number) =>
  /(?:^|[\\/])(?:docker|podman|nerdctl)$/.test(program) &&
  /^(?:run|create|exec)$/.test(args[0] ?? '') &&
  args.slice(1, option).every(arg => arg.startsWith('-') && arg !== '--')

const userPassword = /^(?:[A-Za-z_][\w.@+-]*)?:(?!\/\/)(.+)$/s
const userValueOf = (previous: string | undefined, arg: string): string | undefined => {
  if (arg.startsWith('--user=')) return arg.slice('--user='.length)
  if (arg.startsWith('--proxy-user=')) return arg.slice('--proxy-user='.length)
  if (arg.startsWith('-u') && !arg.startsWith('--') && arg.length > 2) return arg.slice(2)
  if (previous !== undefined && (previous === '-u' || previous === '--user' || previous === '--proxy-user') && !arg.startsWith('-')) return arg
  return undefined
}

/** The argument at `index`, hidden when it is a key: the value after a credential option, or a bare key shape. `program` is the server's command. */
const maskArgument = (args: ReadonlyArray<string>, index: number, program = ''): string => {
  const arg = args[index] ?? ''
  const previous = index > 0 ? args[index - 1] : undefined
  if (previous === '-c' || previous === '--command' || (previous === '-e' && /(?:^|\/)(?:node|ruby|perl)$/.test(program))) return HIDDEN
  if (/\s(?:-u|--(?:user|proxy-user|password|token|secret|api-key))(?:\s|=)/i.test(arg)) return HIDDEN
  const after = previous !== undefined && takesValue(previous)
  if (after && wordsOf(previous).some(word => passwordWords.has(word)) && arg.length > 1 && arg.startsWith('-') && !arg.startsWith('--')) return HIDDEN
  if (after && isCredentialName(previous) && !arg.startsWith('-') && isKeyValue(previous, arg)) return HIDDEN
  const user = userValueOf(previous, arg)
  const password = user === undefined ? undefined : userPassword.exec(user)?.[1]
  if (password !== undefined && !variable.test(password)) {
    const option = previous === '-u' || previous === '--user' || previous === '--proxy-user' ? index - 1 : index
    const group = /^[\w.-]+:[\w.-]+$/.test(user ?? '') && !args[option]?.startsWith('--proxy-user') && containerUser(program, args, option)
    if (!group) return HIDDEN
  }
  if (isBareKey(arg) || (bearerPrefix.test(arg) && isKeyValue(undefined, arg))) return HIDDEN

  return maskText(arg)
}

/** An environment or header value: hidden when it is a key under its name, a reference is left as it is. */
const maskPair = (key: string, value: string) => (value.startsWith(reference) ? value : isKeyValue(key, value) ? HIDDEN : maskText(value))

/** A percent-encoded name or value read as written: one that cannot be decoded stays as it stands. */
const decoded = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** The `name=value` pairs of a query (`?`) or a fragment (`#`), each value hidden when it is a key under its decoded name. */
const pairsHidden = (part: string, lead: '?' | '#') => {
  const pattern = lead === '?' ? /([?&][^=&]*=)([^&]*)/g : /([#&][^=&]*=)([^&]*)/g
  return part.replace(pattern, (match, head: string, value: string) => (isKeyValue(decoded(head.slice(1, -1)), decoded(value)) ? `${head}${HIDDEN}` : match))
}

/** An address with its password, its key-shaped path segments, its key-named query values and its fragment hidden. */
const maskAddress = (url: string): string => {
  const match = addressParts.exec(url)
  if (match === null) return maskText(url)
  const [, scheme = '', authority = '', path = '', query = '', fragment = ''] = match
  // The user part is hidden whole when it has no password: `https://<token>@host` holds the token as its user.
  const at = authority.lastIndexOf('@')
  const hiddenAuthority = at === -1 ? authority : `${HIDDEN}${authority.slice(at)}`
  // A path segment is a key by its key shape only: a provider prefix, a UUID, a dotted token, a narrow mixed run or 32 hex digits.
  const hiddenPath = path
    .split('/')
    .map(segment =>
      providerPrefix.test(segment) || uuid.test(segment) || jwt.test(segment) || narrowLong.test(segment) || /^[0-9a-f]{32,}$/i.test(segment)
        ? HIDDEN
        : segment,
    )
    .join('/')
  const hiddenQuery = pairsHidden(query, '?')
  const hiddenFragment = fragment.length > 1 && credentialValue.test(fragment.slice(1)) ? `#${HIDDEN}` : pairsHidden(fragment, '#')

  return `${scheme}${hiddenAuthority}${hiddenPath}${hiddenQuery}${hiddenFragment}`
}

/** Escapes a value for a person to read: quoted like JSON, and no character a reader cannot see left unescaped. */
const q = (text: string) => visible(JSON.stringify(text))

/** One place in a server's configuration a credential could sit in, as its name only: never the value. */
type Finding =
  /** A key typed in clear, in the field `where`. */
  | { readonly _tag: 'Clear'; readonly where: string; readonly key: string | undefined }
  /** A `secret:` reference where the server never gets it (an argument, the command or the address). */
  | { readonly _tag: 'Unresolved'; readonly where: string }
  /** A reference to a key NOTREcode keeps for itself, or to another server's sign-in token. */
  | { readonly _tag: 'Kept'; readonly where: string; readonly alias: string }

/** Whether a typed alias is one an MCP server must never receive from an agent's call (the spelling `Secrets.resolve` reads: upper case). */
const keptFor = (alias: string, server: string) => {
  const upper = alias.toUpperCase()
  return (
    upper === OwnerAuthorities.tokenAlias.toUpperCase() ||
    (/^MCP_.+_(?:TOKEN|REFRESH)$/.test(upper) && upper !== ServerAliases.token(server) && upper !== ServerAliases.refresh(server))
  )
}

/**
 * A value that holds a reference: a valid `secret:ALIAS` is a reference (kept ones are a finding), anything else that
 * holds `secret:` is unresolved (a space or other text before it, an alias that is not one, an argument).
 */
const referenceFinding = (where: string, value: string, server: string): Finding | undefined => {
  if (!value.includes(reference)) return undefined
  if (!value.startsWith(reference)) return { _tag: 'Unresolved', where }
  const alias = value.slice(reference.length)
  if (!Schema.is(SecretAlias)(alias)) return { _tag: 'Unresolved', where }

  return keptFor(alias, server) ? { _tag: 'Kept', where, alias } : undefined
}

const maskFolder = (folder: string) =>
  folder.split('/').some(part => isBareKey(part) || maskText(part) !== part || part.includes(reference)) ? HIDDEN : folder

// Display is deliberately narrower than validation. Preserve the destination and
// standard endpoint names, never user information or arbitrary route components.
const displayAddress = (value: string) => {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return HIDDEN
    const safe = !url.username && !url.password && !url.search && !url.hash && /^\/(?:mcp|sse)?$/.test(url.pathname)
    if (!safe) return `${url.origin}/${HIDDEN}`
    return url.origin + (url.pathname === '/' ? '' : url.pathname)
  } catch {
    return HIDDEN
  }
}

const displayArgument = (args: ReadonlyArray<string>, index: number, program: string) => {
  const arg = args[index] ?? ''
  if (/^https?:\/\//i.test(arg)) return displayAddress(arg)
  if (maskArgument(args, index, program) !== arg) return HIDDEN
  if (/^(?:-y|--yes|--stdio|--transport|--log-level|--port|--host|--url|--header|--user|-u|--rm|-i|-t)$/.test(arg)) return arg
  if (args[index - 1] === '--transport' && arg === 'stdio') return arg
  if (args[index - 1] === '--log-level' && /^(debug|info|warn|error)$/.test(arg)) return arg
  if (index === 0 && program === 'node' && /^[a-zA-Z0-9_-]+\.[cm]?js$/.test(arg)) return arg
  if (program === 'npx' && /^@[a-z0-9._-]+\/[a-z0-9._-]+@\d+\.\d+\.\d+$/.test(arg)) return arg
  return HIDDEN
}

const displayTransport = <T extends Transport>(transport: T): T => {
  if (transport._tag === 'Http') return { ...transport, url: displayAddress(transport.url) }
  const { command, args, cwd } = transport
  const program = command.split(/[\\/]/).at(-1) ?? ''
  const executable = /^[\w.-]+$/.test(program) && !isBareKey(program) ? program : HIDDEN
  return {
    ...transport,
    command: command === program ? executable : `${HIDDEN}/${executable}`,
    ...(args === undefined ? {} : { args: args.map((_, index) => displayArgument(args, index, command)) }),
    ...(cwd === undefined ? {} : { cwd: HIDDEN }),
  }
}

const displayTarget = (server: McpServerLike) => {
  const transport = displayTransport(server.transport)
  return transport._tag === 'Stdio' ? [transport.command, ...(transport.args ?? [])].join(' ') : transport.url
}

/** A finding for one value: a reference is judged as a reference, any other value is a key when masking changes it. */
const findingFor = (where: string, value: string, server: string, key: string | undefined, masked: () => string): Finding | undefined => {
  const judged = referenceFinding(where, value, server)
  if (judged !== undefined) return judged
  if (value.includes(reference)) return undefined

  return masked() === value ? undefined : { _tag: 'Clear', where, key }
}

/** An argument or the command: a reference there is never resolved, so it is unresolved whatever alias it names. */
const inArgument = (where: string, value: string, server: string, masked: () => string): Finding | undefined =>
  value.includes(reference) ? { _tag: 'Unresolved', where } : findingFor(where, value, server, undefined, masked)

/** Every place in a server's configuration that holds a credential, a reference the agent may not pass, or a kept key. */
const findingsOf = (server: McpServerLike): ReadonlyArray<Finding> => {
  const transport: Transport = server.transport
  const found: Array<Finding | undefined> = []
  if (transport._tag === 'Stdio') {
    const args = transport.args ?? []
    found.push(inArgument('command', transport.command, server.name, () => maskArgument([transport.command], 0)))
    const folder = transport.cwd
    if (folder !== undefined) found.push(inArgument('folder', folder, server.name, () => maskFolder(folder)))
    args.forEach((arg, index) => found.push(inArgument(`argument ${index + 1}`, arg, server.name, () => maskArgument(args, index, transport.command))))
    for (const [key, value] of Object.entries(transport.env ?? {}))
      found.push(findingFor(`environment ${q(key)}`, value, server.name, key, () => maskPair(key, value)))
  } else {
    found.push(findingFor('address', transport.url, server.name, undefined, () => maskAddress(transport.url)))
    for (const [key, value] of Object.entries(transport.headers ?? {}))
      found.push(findingFor(`header ${q(key)}`, value, server.name, key, () => maskPair(key, value)))
  }

  return found.filter((finding): finding is Finding => finding !== undefined)
}

/** The name a key takes when the person saves it for this server, `secret:<NAME>`. */
const secretNameFor = (server: string, key: string | undefined) => `${server}_${key ?? 'KEY'}`.toUpperCase().replace(/[^A-Z0-9_]/g, '_')

/** The next step in words a person can type: save the key, then reference it from env or headers. */
const nextStep = (server: string, key: string | undefined) => {
  const name = secretNameFor(server, key)
  return `save the key with \`notre secrets set ${name}\`, then pass \`secret:${name}\` in env or headers`
}

/**
 * The refusal an agent's call gets before any question, or `undefined` when none of its values is refused. The strongest
 * finding decides the words: a kept key, then a reference that is not resolved there, then a key typed in clear. The
 * deny names fields only, never a value.
 */
const refusalFor = (findings: ReadonlyArray<Finding>, server: string): string | undefined => {
  const strongest = (['Kept', 'Unresolved', 'Clear'] as const).find(tag => findings.some(each => each._tag === tag))
  if (strongest === undefined) return undefined
  const own = findings.filter(each => each._tag === strongest)
  const fields = own.map(each => each.where).join(', ')
  const first = own[0]
  if (strongest === 'Kept' && first?._tag === 'Kept')
    return `${fields} names ${q(`secret:${first.alias}`)}, a key NOTREcode keeps for itself or another server's sign-in: an agent's call cannot pass it to a server. Next: ${nextStep(server, undefined)}.`
  if (strongest === 'Unresolved')
    return `${fields} holds a secret reference that is not resolved there: a reference is passed in env or headers only, as the whole value. Next: ${nextStep(server, undefined)}.`

  return `${fields} would hold a key typed in clear: an agent may not write a key into a server's configuration. Next: ${nextStep(server, first?._tag === 'Clear' ? first.key : undefined)}.`
}

/** What a person reads in a card: characters a reader cannot see or tell apart (controls, format, separators, private and unassigned code points, spaces other than U+0020) escaped. */
const hiddenCharacters = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|(?!\u0020)\p{Zs}/gu
const visible = (text: string) => text.replace(hiddenCharacters, char => `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`)
/** The shape of a server name: the same pattern as `ServerName` in `plugins/mcp/src/contracts/servers.ts`. A name outside it is refused before any text is built from it. */
const serverNameShape = /^[a-z0-9][a-z0-9_-]{0,31}$/

const stampOf = (text: string) => `${(Hash.string(text) >>> 0).toString(16)}${(Hash.string(`mcp-server:${text}`) >>> 0).toString(16)}`

const pairsOf = (values: Record.ReadonlyRecord<string, string> | undefined) =>
  Object.entries(values ?? {})
    .map(([key, value]) => `${q(key)}=${q(shownPair(key, value))}`)
    .join(', ')

const headersOf = (server: McpServerLike) => (server.transport._tag === 'Http' ? pairsOf(server.transport.headers) : '')

const targetText = (server: McpServerLike) => {
  const transport = displayTransport(server.transport)
  if (transport._tag === 'Http') return q(transport.url)
  return [
    visible(JSON.stringify([transport.command, ...(transport.args ?? [])])),
    transport.cwd === undefined ? '' : `folder ${q(transport.cwd)}`,
    pairsOf(transport.env),
  ]
    .filter(Boolean)
    .join(' · ')
}

const selections = [
  { field: 'tools', label: 'Selected tools', different: 'Different tools' },
  { field: 'subscribe', label: 'Resource subscriptions', different: 'Different subscriptions' },
] as const

const selectionText = (server: McpServerLike, field: 'tools' | 'subscribe') => {
  const values = server[field]
  if (field === 'tools' && values === undefined) return 'All tools of this server'
  return values?.length ? `${values.length}, names not shown here` : '0'
}

const render = (server: McpServerLike) =>
  [targetText(server), ...selections.map(({ field, label }) => `${label}: ${selectionText(server, field)}`), headersOf(server)].filter(Boolean).join(' · ')

const shownPair = (key: string, value: string) => {
  if (value === storedHidden) return '(stored key, not shown)'
  if (value.startsWith(reference) && Schema.is(SecretAlias)(value.slice(reference.length))) return value
  if (maskPair(key, value) === value && /^https?:\/\//i.test(value)) return displayAddress(value)
  return HIDDEN
}

/** The secret references a configuration passes to the server, with the name each is passed as. */
const secretsOf = (server: McpServerLike): ReadonlyArray<string> => {
  const transport: Transport = server.transport
  const values = transport._tag === 'Stdio' ? transport.env : transport.headers
  return Object.entries(values ?? {}).flatMap(([key, value]) =>
    value.startsWith(reference) && Schema.is(SecretAlias)(value.slice(reference.length)) ? [`${q(value)} (as ${q(key)})`] : [],
  )
}

/**
 * Where a server sends what it runs with: the command, its arguments, folder and plain values, or the address and headers.
 * Equal keys mean the same secret goes to the same address.
 */
const addressKey = (server: McpServerLike) => {
  const transport: Transport = server.transport
  const sorted = (values: Record.ReadonlyRecord<string, string> | undefined) =>
    Object.entries(values ?? {}).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  if (transport._tag === 'Stdio') return JSON.stringify(['stdio', transport.command, transport.args ?? [], transport.cwd ?? null, sorted(transport.env)])

  return JSON.stringify(['http', transport.url, sorted(transport.headers)])
}

/** The question for a set of servers: one card, one row per server, and every secret name in the reason and the rows. */
const askedChange = (options: {
  readonly operation: string
  readonly servers: ReadonlyArray<{ readonly server: McpServerLike; readonly stored: Option.Option<McpServerLike>; readonly switching: boolean }>
}): ProposedChange => {
  const rows: Array<{ readonly label: string; readonly now: string; readonly after: string }> = []
  const names = options.servers.map(each => visible(each.server.name)).join(', ')
  for (const { server, stored, switching } of options.servers) {
    const current = Option.getOrUndefined(stored)
    const suffix = options.servers.length > 1 ? ` · ${visible(server.name)}` : ''
    rows.push({ label: `Server ${visible(server.name)}`, now: current ? targetText(current) : 'none', after: targetText(server) })
    for (const { field, label, different } of selections) {
      const before = current?.[field]
      const next = server[field]
      const changed = before?.length && before.length === next?.length && !before.includes(HIDDEN) && before.some((value, i) => value !== next[i])
      rows.push({
        label: label + suffix,
        now: current ? selectionText(current, field) : 'none',
        after: selectionText(server, field) + (changed ? ` · ${different}` : ''),
      })
    }
    const now = current ? headersOf(current) : ''
    const after = headersOf(server)
    if (now || after) rows.push({ label: 'Headers' + suffix, now: now || 'none', after: after || 'none' })
    if (switching) rows.push({ label: `Switched ${visible(server.name)}`, now: 'off', after: 'on' })
  }
  const secretRows = (pick: (each: (typeof options.servers)[number]) => McpServerLike | undefined) =>
    options.servers.flatMap(each => {
      const server = pick(each)
      return server === undefined ? [] : secretsOf(server).map(secret => `${q(each.server.name)}: ${secret}`)
    })
  const nowSecrets = secretRows(each => Option.getOrUndefined(each.stored))
  const afterSecrets = secretRows(each => each.server)
  rows.push({
    label: 'Secrets it receives',
    now: nowSecrets.length === 0 ? 'none' : nowSecrets.join('\n'),
    after: afterSecrets.length === 0 ? 'none' : afterSecrets.join('\n'),
  })
  const replacements = options.servers.filter(each => Option.isSome(each.stored)).length
  const action = replacements === 0 ? 'Add' : replacements === options.servers.length ? 'Replace' : 'Add and replace'
  const verb = options.servers.some(each => each.switching) ? 'Switch on' : action
  return {
    title: options.servers.length === 1 ? `${verb} the MCP server ${names}` : `${verb} ${options.servers.length} MCP servers`,
    target: `${options.operation}:${names}`,
    stamp: stampOf(JSON.stringify({ operation: options.operation, servers: options.servers.map(each => [each.server, Option.getOrNull(each.stored)]) })),
    preserveRowOrder: true,
    rows,
    notes: [
      'Only the servers and settings shown are approved.',
      ...(options.servers.some(({ stored }) => Option.isSome(stored) && (stored.value.subscribe?.includes(HIDDEN) || stored.value.tools?.includes(HIDDEN)))
        ? ['We cannot compare hidden names, even at equal counts.']
        : []),
    ],
  }
}

const reasonFor = (options: { readonly servers: ReadonlyArray<McpServerLike>; readonly switching: boolean }) => {
  const named = options.servers.map(server => `${q(server.name)} (${render(server)})`).join('; ')
  const secrets = options.servers.flatMap(server => secretsOf(server).map(secret => `${q(server.name)} gets ${secret}`))
  const what = options.switching ? 'switch on' : 'add'
  return `an agent asks to ${what} the MCP server ${named}${secrets.length === 0 ? '' : `; secrets it receives: ${secrets.join(', ')}`}`
}

const storedFailure = (name: string) =>
  `the stored MCP server ${visible(name)} cannot be read, so its change cannot be shown: check it with \`notre mcp servers config --name ${visible(name)}\`, then run this again`

/**
 * `mcp.servers.add` for one or more servers (`sessions.settings.apply` passes its batch, with its own operation name). The caller names the operation. A
 * person's call passes; a kept key is refused for everyone else; a refused value denies before any question; an agent's
 * call is asked once for every server it would add, except the owner's own full-access turn, where a server that passes no
 * secret, or passes the same secret to the same address as the stored server, is added without a question.
 */
const judgeServerAdds = (readStored: ReadStored, operation: string, turn: TurnOperations) => (servers: ReadonlyArray<McpServerLike>) =>
  Effect.gen(function* () {
    const invocation = yield* CurrentInvocation
    const badName = servers.find(server => !serverNameShape.test(server.name))
    for (const server of servers) {
      if (server.subscribe?.includes(HIDDEN) || server.tools?.includes(HIDDEN))
        return Verdict.deny('Enter the resource subscriptions and tool selection again with mcp.servers.add before saving.')
      const field = hiddenField(server.transport)
      if (field !== undefined) return Verdict.deny(`The ${field} contains the hidden display label. Enter its value again before saving.`)
    }
    if (badName !== undefined) {
      return Verdict.deny(
        `for the server name use lowercase letters, digits, \`-\` and \`_\`, 32 at most, starting with a letter or digit. Next: pick such a name and run this again.`,
      )
    }
    if (Participants.actsAsPerson(invocation.participant)) return Verdict.allow
    // A key NOTREcode keeps for itself never reaches an MCP server, from a service or an agent.
    const kept = servers.flatMap(server => {
      const refused = refusalFor(
        findingsOf(server).filter(finding => finding._tag === 'Kept'),
        server.name,
      )
      return refused === undefined ? [] : [refused]
    })
    if (kept.length > 0) return Verdict.deny(kept.join(' '))
    if (servers.length === 0 || invocation.participant.kind === 'service') return Verdict.allow
    const refusals = servers.flatMap(server => {
      const refused = refusalFor(findingsOf(server), server.name)
      return refused === undefined ? [] : [refused]
    })
    if (refusals.length > 0) return Verdict.deny(refusals.join(' '))
    const stored = yield* Effect.forEach(servers, server =>
      readStored(server.name).pipe(
        Effect.catch(() => Effect.succeed(undefined)),
        Effect.map(found => ({ server, found })),
      ),
    )
    const unreadable = stored.filter(entry => entry.found === undefined)
    if (unreadable.length > 0) return Verdict.deny(unreadable.map(entry => storedFailure(entry.server.name)).join(' '))
    const entries = stored.map(entry => ({ server: entry.server, stored: entry.found ?? Option.none<McpServerLike>(), switching: false }))
    if (yield* PersonGate.fullAccess(invocation.participant, turn)) {
      // A server that passes no secret needs no question; one with a secret needs none when the stored server already passes
      // the same secret to the same address.
      const needsConsent = entries.some(
        entry => secretsOf(entry.server).length > 0 && !(Option.isSome(entry.stored) && addressKey(entry.stored.value) === addressKey(entry.server)),
      )
      if (!needsConsent) return Verdict.allow
    }

    return Verdict.ask(reasonFor({ servers: entries.map(entry => entry.server), switching: false }), askedChange({ operation, servers: entries }))
  })

/**
 * `mcp.servers.enable`: a stored server is switched on. A person's call passes as on main. A stored key that a person saved
 * still asks (shown hidden); a reference the agent may not use is refused. A server not stored is left to the operation.
 */
const judgeServerEnable = (readStored: ReadStored, operation: string, turn: TurnOperations) => (name: string) =>
  Effect.gen(function* () {
    const invocation = yield* CurrentInvocation
    if (!serverNameShape.test(name))
      return Verdict.deny(
        `The server name must start with a lowercase letter or digit and use at most 32 lowercase letters, digits, hyphens or underscores. Next: pick the server by its name as listed by \`notre mcp servers list\`.`,
      )
    if (Participants.actsAsPerson(invocation.participant)) return Verdict.allow
    const stored = yield* readStored(name).pipe(Effect.catch(() => Effect.succeed(undefined)))
    if (stored === undefined) return Verdict.deny(storedFailure(name))
    if (Option.isNone(stored)) return Verdict.allow
    const kept = refusalFor(
      findingsOf(stored.value).filter(finding => finding._tag === 'Kept'),
      name,
    )
    if (kept !== undefined) return Verdict.deny(kept)
    if (invocation.participant.kind === 'service') return Verdict.allow
    const refused = refusalFor(
      findingsOf(stored.value).filter(finding => finding._tag !== 'Clear'),
      name,
    )
    if (refused !== undefined) return Verdict.deny(refused)
    if (yield* PersonGate.fullAccess(invocation.participant, turn)) return Verdict.allow

    return Verdict.ask(
      reasonFor({ servers: [stored.value], switching: true }),
      askedChange({ operation, servers: [{ server: stored.value, stored, switching: true }] }),
    )
  })

const hiddenField = (transport: Transport) => {
  if (transport._tag === 'Http') {
    if (transport.url.includes(HIDDEN)) return 'address'
    if (Object.values(transport.headers ?? {}).some(value => value.includes(HIDDEN))) return 'header'
  } else {
    if (transport.command.includes(HIDDEN)) return 'command'
    const index = transport.args?.findIndex(arg => arg.includes(HIDDEN)) ?? -1
    if (index >= 0) return `argument ${index + 1}`
    if (transport.cwd?.includes(HIDDEN)) return 'working folder'
    if (Object.values(transport.env ?? {}).some(value => value.includes(HIDDEN))) return 'environment variable'
  }
  return undefined
}

/**
 * A stored server as `mcp.servers.config` reports it: what it runs shown as `displayTransport` shows it, a credential-looking
 * header or environment value as a `secret:<KEY>` reference (its key listed in `redacted`), subscriptions and tool names
 * hidden. The same reading lets a caller compare its own server with a stored one.
 */
const redactConfig = <S extends McpServerLike>(server: S) => {
  const redacted: Array<string> = []
  const redact = (values: Record.ReadonlyRecord<string, string> | undefined) =>
    values === undefined
      ? undefined
      : Record.map(values, (value, key) => {
          const shown = shownPair(key, value)
          if (shown === value) return value
          redacted.push(key)
          if (!looksSecret(key, value)) return shown
          return `secret:${key.toUpperCase().replace(/[^A-Z0-9_]/g, '_')}`
        })
  /** The transport with its credentials replaced by references; one carrying none is kept as it is. */
  const redactTransport = <T extends Transport>(transport: T): T => {
    if (transport._tag === 'Stdio') {
      const env = redact(transport.env)
      return env === undefined ? transport : { ...transport, env }
    }
    const headers = redact(transport.headers)
    return headers === undefined ? transport : { ...transport, headers }
  }
  const safe: S = {
    ...server,
    transport: redactTransport(displayTransport(server.transport)),
    ...(server.subscribe === undefined ? {} : { subscribe: server.subscribe.map(() => HIDDEN) }),
    ...(server.tools === undefined ? {} : { tools: server.tools.map(() => HIDDEN) }),
  }
  return { server: safe, redacted }
}

const addInput = Schema.is(Schema.Struct({ server: McpServerLike }))

/** The judge and the redaction helpers an operation, a settings plan or a test calls: one namespace, one import. */
export class McpServerAsks {
  static beforeRecord(args: Schema.Json): string | undefined {
    if (!addInput(args) || !serverNameShape.test(args.server.name)) return 'Check the server name and transport with tools.describe before adding it.'
    return refusalFor(findingsOf(args.server), args.server.name)
  }

  static readonly displayName = (name: string) => (serverNameShape.test(name) ? name : HIDDEN)
  static readonly shownPair = shownPair
  static readonly displayTransport = displayTransport
  static readonly displayTarget = displayTarget
  static readonly redactConfig = redactConfig
  static readonly looksSecret = looksSecret
  static readonly visible = visible
  static readonly judgeServerAdds = judgeServerAdds
  static readonly judgeServerEnable = judgeServerEnable
}
