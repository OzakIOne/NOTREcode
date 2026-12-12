import { Effect } from 'effect'
import { type Check, type CheckContext, CheckFailure, Checks, type Status } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * plans/17 SEC4 (V361): each vault row is proved against a fake CLI, and only the `pass` half is live
 * (`plugins/secret-vaults/artifacts/pass-live.txt`). The other four need an account nobody else has, so the proof is a
 * periodic check on this machine: it reads one **disposable** item the vault's variables name, and compares the sha256 of
 * what came back with the digest the operator stored. A value never reaches the report — the check hashes the CLI's
 * stdout and judges the hash, and every sentence it prints names the item, the digests or the CLI's stderr.
 */

/** One read exactly as the CLI answered. Only this module holds `stdout`, and only to hash it. */
export interface VaultReading {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
}

/** What the operator prepared for one vault: the disposable item, and the sha256 of the value it holds. */
export interface VaultExpectation {
  readonly id: string
  readonly label: string
  /** The item, in the vault's own words (a name, or an `op://` reference); the report names it. */
  readonly item: string
  /** Lowercase hex sha256 of the value, as `sha256sum` prints it; compared, never derived from the read. */
  readonly sha256: string
  /** The exact command that unlocks this vault, from `plugins/secret-vaults/src/vaults.ts`. */
  readonly unlock: string
}

/** A verdict as a report line, before it becomes the check's result: the same three states a `CheckResult` has. */
export interface VaultVerdict {
  readonly status: Status
  readonly detail: string
  readonly hint?: string
  readonly evidence?: string
}

/** The one trailing newline every vault adds. Nothing else is stripped: a value keeps the spaces it was stored with. */
const withoutNewline = (stdout: string): string => (stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout)

/** sha256 hex over WebCrypto: the digest `sha256sum` prints, without a child process and without a service to provide. */
const sha256Hex = (text: string) =>
  Effect.promise(async () => {
    const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
  })

/** The short form two digests are compared by in a sentence; the evidence keeps both in full. */
const short = (hex: string): string => `${hex.slice(0, 12)}…`

/** The verdicts the four vault checks share, kept apart from the spawn so a fixture proves them. */
export class SecretVaultChecks {
  /**
   * Judge one read. A refused read quotes the CLI's stderr, which is where it says it is locked and how to unlock it; the
   * bytes it printed are hashed and compared, and the hash — never the bytes — is what any field of the verdict holds.
   */
  static judge(reading: VaultReading, expectation: VaultExpectation): Effect.Effect<VaultVerdict> {
    const named = `${expectation.label} (\`${expectation.id}\`): ${expectation.item}`
    const expected = expectation.sha256.trim().toLowerCase()
    return Effect.gen(function* () {
      if (reading.exitCode !== 0)
        return {
          status: 'failed',
          detail: `${named}: the CLI exited ${String(reading.exitCode)} instead of printing the item`,
          hint: `${expectation.unlock} Then run the check again.`,
          evidence: Checks.quote(reading.stderr.trim() === '' ? '(the CLI wrote nothing to stderr)' : reading.stderr, 6),
        }
      const actual = yield* sha256Hex(withoutNewline(reading.stdout))
      if (actual !== expected)
        return {
          status: 'failed',
          // The length is safe (a length is not a value); the digests say which item this is without printing it.
          detail: `${named}: printed ${String(withoutNewline(reading.stdout).length)} bytes whose sha256 is ${short(actual)}, not ${short(expected)}`,
          hint: `Store the disposable item the variable names again (\`${expectation.item}\`), or point the variable at the item whose value hashes to ${expected}.`,
          evidence: `${named}\nexpected sha256: ${expected}\nread sha256:     ${actual}`,
        }
      return {
        status: 'passed',
        detail: `${named}: the CLI printed the value whose sha256 is ${short(actual)}`,
        evidence: `${named}\nsha256: ${actual}`,
      }
    })
  }
}

/** One vault program, as `plugins/secret-vaults/src/vaults.ts` defines it: the read command and the fix when it refuses. */
interface VaultSpec {
  /** The end of the check id, and the middle of its two variables: `NOTRECODE_VERIFY_<ENV>_ITEM`. */
  readonly slug: string
  readonly id: string
  readonly label: string
  readonly binary: string
  readonly title: string
  readonly read: (item: string) => ReadonlyArray<string>
  /** `<env>_ITEM` names the disposable item, `<env>_SHA256` the digest of the value it holds. */
  readonly env: string
  readonly unlock: string
}

const secret: VaultSpec = {
  slug: 'secret',
  id: 'secret-cli',
  label: 'the `secret` CLI',
  binary: 'secret',
  title: '`secret get` reads one disposable item from the `secret` CLI',
  read: item => ['get', item],
  env: 'NOTRECODE_VERIFY_SECRET',
  unlock: 'Run `secret unlock` in the shell that starts `mao serve`, then retry.',
}

const op: VaultSpec = {
  slug: 'op',
  id: 'op',
  label: '1Password',
  binary: 'op',
  title: '`op read` reads one disposable 1Password item',
  read: item => ['read', item],
  env: 'NOTRECODE_VERIFY_OP',
  unlock: 'Run `eval $(op signin)` in the shell that starts `mao serve`, then retry.',
}

const bw: VaultSpec = {
  slug: 'bw',
  id: 'bw',
  label: 'Bitwarden',
  binary: 'bw',
  title: '`bw get password` reads one disposable Bitwarden item',
  read: item => ['get', 'password', item],
  env: 'NOTRECODE_VERIFY_BW',
  unlock: 'Run `export BW_SESSION=$(bw unlock --raw)` in the shell that starts `mao serve`, then retry.',
}

const doppler: VaultSpec = {
  slug: 'doppler',
  id: 'doppler',
  label: 'Doppler',
  binary: 'doppler',
  title: '`doppler secrets get --plain` reads one disposable Doppler secret',
  read: item => ['secrets', 'get', item, '--plain'],
  env: 'NOTRECODE_VERIFY_DOPPLER',
  unlock: 'Run `doppler login` in the shell that starts `mao serve`, then retry.',
}

/** A verdict as a check's result: the one place a status becomes the report's shape. */
const settle = (verdict: VaultVerdict): Effect.Effect<ReturnType<typeof Checks.passed>, CheckFailure> =>
  verdict.status === 'skipped'
    ? Effect.succeed(Checks.skipped(verdict.detail))
    : verdict.status === 'failed'
      ? Effect.fail(
          new CheckFailure({
            message: verdict.detail,
            ...(verdict.hint === undefined ? {} : { hint: verdict.hint }),
            ...(verdict.evidence === undefined ? {} : { evidence: verdict.evidence }),
          }),
        )
      : Effect.succeed(verdict.evidence === undefined ? Checks.passed(verdict.detail) : Checks.passed(verdict.detail, verdict.evidence))

/** One check per real vault CLI: it spawns the binary, hashes what it printed, and settles the verdict. */
const liveRead = (spec: VaultSpec): Check => ({
  id: `secret-vaults/${spec.slug}-real`,
  title: spec.title,
  // Free: one local read of an item the operator created for this purpose.
  cost: 'none',
  ledger: 'SEC4',
  requires: {
    env: [`${spec.env}_ITEM`, `${spec.env}_SHA256`],
    binaries: [spec.binary],
    note: `needs ${spec.binary}, a signed-in account, and ${spec.env}_ITEM (one disposable item) with ${spec.env}_SHA256 (its value's sha256)`,
  },
  run: (context: CheckContext) =>
    Effect.gen(function* () {
      const item = context.env[`${spec.env}_ITEM`] ?? ''
      const sha256 = context.env[`${spec.env}_SHA256`] ?? ''
      // The runner skips on `requires`; this is the same answer for a check run by hand, and it names both variables.
      if (item === '' || sha256 === '')
        return Checks.skipped(
          `needs ${spec.env}_ITEM and ${spec.env}_SHA256: create one disposable item in ${spec.label} and export the item name and \`printf %s "$value" | sha256sum\``,
        )
      const reading = yield* Commands.run({
        command: spec.binary,
        args: spec.read(item),
        timeoutMs: 60_000,
      })
      return yield* settle(yield* SecretVaultChecks.judge(reading, { id: spec.id, label: spec.label, item, sha256, unlock: spec.unlock }))
    }),
})

export const secretReal = liveRead(secret)
export const opReal = liveRead(op)
export const bwReal = liveRead(bw)
export const dopplerReal = liveRead(doppler)
