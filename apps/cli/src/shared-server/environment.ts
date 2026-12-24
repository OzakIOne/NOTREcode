import { Mac, SecureRandom } from 'effect/crypto'
import { Effect, Layer } from 'effect'

const allowed = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ'] as const
const allowedNames = new Set<string>(allowed)

/**
 * The shared server's own variables (`NOTRECODE_SHARED_SERVER`, the test overrides `NOTRECODE_SHARED_SERVER_*`) are about the
 * terminal that reads them: a shell or tool must neither find them in the server's environment nor get a slot of its own
 * because it set one.
 */
const isOwnVariable = (name: string) => name.startsWith('NOTRECODE_SHARED_SERVER')

/** The daemon's environment: the allowlist and every `NOTRECODE_*` variable the starter holds, minus the server's own. */
export const daemonEnvironment = (env: Readonly<Record<string, string | undefined>>) => {
  const kept: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || isOwnVariable(name)) continue
    if (allowedNames.has(name) || name.startsWith('NOTRECODE_')) kept[name] = value
  }
  return kept
}

const macLayer = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))
const encoder = new TextEncoder()

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

/** What the key signs: the `NOTRECODE_*` set as a sorted JSON list of `[name, value]` pairs, so order and `PATH` never split a slot and no value can forge another entry. */
const secretSet = (env: Readonly<Record<string, string | undefined>>) =>
  JSON.stringify(
    Object.keys(env)
      .filter(name => name.startsWith('NOTRECODE_') && !isOwnVariable(name) && env[name] !== undefined)
      .sort()
      .map(name => [name, env[name] ?? '']),
  )

/**
 * The 16 hex characters that split slots by secret set: an HMAC of the sorted `NOTRECODE_*` variables keyed by
 * `<home>/servers/key`. A shell with other secrets gets its own server instead of borrowing another's
 * (plans/03-harness.md, "Shared kernel for terminal sessions"); the key keeps low-entropy secrets from being guessed
 * out of a directory name. The server's own variables are not secrets: they never split a slot.
 */
export const envKey = (options: { readonly key: Uint8Array; readonly env: Readonly<Record<string, string | undefined>> }) =>
  Effect.gen(function* () {
    const mac = yield* Mac.Mac
    const hmacKey = yield* Mac.key(Mac.hmacSha256, options.key)
    const tag = yield* mac.sign(hmacKey, encoder.encode(secretSet(options.env)))

    return hex(tag).slice(0, 16)
  }).pipe(Effect.provide(macLayer))

/**
 * Names that describe one process rather than what it may do: the unit, handover and folder a `notre serve` was started
 * with, whether to open a browser, and the test run that owns it. A terminal never holds the server's.
 */
const describesProcess = (name: string) =>
  name.startsWith('NOTRECODE_SERVE_') ||
  name.startsWith('NOTRECODE_TEST_OWNER_') ||
  ['NOTRECODE_NOTIFY_SOCKET', 'NOTRECODE_PROJECT', 'NOTRECODE_OPEN'].includes(name)

/**
 * The key a live server and a terminal compare: `envKey` without the names above, and with the home and profile each side
 * really uses, so a home left to its default and the same one written out, or `--profile` and its variable, do not differ.
 */
export const terminalKey = (options: {
  readonly key: Uint8Array
  readonly env: Readonly<Record<string, string | undefined>>
  readonly home: string
  readonly profile: string | undefined
}) =>
  envKey({
    key: options.key,
    env: {
      ...Object.fromEntries(Object.entries(options.env).filter(([name]) => !describesProcess(name))),
      NOTRECODE_HOME: options.home,
      NOTRECODE_PROFILE: options.profile === '' ? undefined : options.profile,
    },
  })
