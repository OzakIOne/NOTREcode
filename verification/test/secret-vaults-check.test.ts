import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { bwReal, dopplerReal, opReal, SecretVaultChecks, secretReal } from '../src/checks/secret-vaults.ts'

/**
 * plans/17 SEC4 (V361): `plugins/secret-vaults/README.md` proves the five vault rows against fake CLIs, and the `pass` half
 * is proven live (`plugins/secret-vaults/artifacts/pass-live.txt`). The other four need a real account and one disposable
 * item in it, so the proof is a periodic check: it reads the item its variables name and compares its sha256 with the
 * digest the operator stored. The value is never quoted, by the check or by this file — every fixture below is a boolean
 * or a digest comparison, which is why one of them stores a value to prove it reaches no field.
 */

/** The fixture value, and the digest `printf %s '<value>' | sha256sum` prints for it. */
const value = 'sk-secret-vaults-live-2026-11-30'
const digest = 'dcbcdddcab0bf140088fd6cf94111287e24b60638e9c0188926109b42fa20557'

const expectation = {
  id: 'bw',
  label: 'Bitwarden',
  item: 'NOTRECODE_VERIFY_BW_ITEM (maocode-verify-vault)',
  sha256: digest,
  unlock: 'Run `export BW_SESSION=$(bw unlock --raw)` in the shell that starts `mao serve`, then retry.',
}

const judge = (reading: { exitCode: number | null; stdout: string; stderr: string }) => SecretVaultChecks.judge(reading, expectation)

describe('secret-vaults live read verdict', () => {
  it.effect('fails a read that printed a value with another digest, and the value reaches no field of the verdict', () =>
    Effect.gen(function* () {
      const verdict = yield* judge({ exitCode: 0, stdout: `sk-other-value-42\n`, stderr: '' })
      expect(verdict.status).toBe('failed')
      // The failing-first fixture of the work order: a value was printed, so this run cannot prove the item.
      expect(JSON.stringify(verdict)).not.toContain('sk-other-value-42')
      expect(verdict.detail).toContain('sha256')
    }),
  )

  it.effect('passes the item whose value hashes to the stored digest, and quotes only the digest', () =>
    Effect.gen(function* () {
      const verdict = yield* judge({ exitCode: 0, stdout: `${value}\n`, stderr: '' })
      expect(verdict.status).toBe('passed')
      expect(verdict.evidence).toContain(digest)
      expect(JSON.stringify(verdict)).not.toContain(value)
    }),
  )

  it.effect('compares the bytes without the one trailing newline every vault adds, and keeps the spaces of a value', () =>
    Effect.gen(function* () {
      expect((yield* judge({ exitCode: 0, stdout: `${value}\n`, stderr: '' })).status).toBe('passed')
      // A value with a trailing space is another value: the newline is stripped, nothing else is.
      expect((yield* judge({ exitCode: 0, stdout: `${value} \n`, stderr: '' })).status).toBe('failed')
    }),
  )

  it.effect("fails a refused read with the vault's unlock command, quoting stderr and never stdout", () =>
    Effect.gen(function* () {
      const verdict = yield* judge({ exitCode: 1, stdout: `${value}\n`, stderr: 'Vault is locked.\n' })
      expect(verdict.status).toBe('failed')
      expect(verdict.hint).toContain('bw unlock')
      expect(verdict.evidence).toContain('Vault is locked.')
      expect(JSON.stringify(verdict)).not.toContain(value)
    }),
  )

  it.effect('names both digests when they differ, so the operator sees which item is wrong without the value', () =>
    Effect.gen(function* () {
      const verdict = yield* judge({ exitCode: 0, stdout: 'sk-other-value-42\n', stderr: '' })
      expect(verdict.evidence).toContain(digest)
      expect(verdict.evidence).toContain('sha256')
      expect(verdict.evidence?.match(/[0-9a-f]{12}/gu)?.length).toBeGreaterThanOrEqual(2)
    }),
  )

  it.effect('accepts a digest the operator pasted in capitals and compares it lowercased', () =>
    Effect.gen(function* () {
      const verdict = yield* SecretVaultChecks.judge(
        { exitCode: 0, stdout: `${value}\n`, stderr: '' },
        {
          ...expectation,
          sha256: digest.toUpperCase(),
        },
      )
      expect(verdict.status).toBe('passed')
    }),
  )
})

describe('secret-vaults live checks', () => {
  it('declares one cheap check per vault the fake CLIs stand in for, on plans/17 SEC4', () => {
    expect([secretReal, opReal, bwReal, dopplerReal].map(check => check.id)).toEqual([
      'secret-vaults/secret-real',
      'secret-vaults/op-real',
      'secret-vaults/bw-real',
      'secret-vaults/doppler-real',
    ])
    for (const check of [secretReal, opReal, bwReal, dopplerReal]) {
      expect(check.cost).toBe('none')
      expect(check.ledger).toBe('SEC4')
    }
  })

  it('skips, naming both variables, when this machine has set only one of them', () => {
    for (const [check, prefix] of [
      [opReal, 'NOTRECODE_VERIFY_OP'],
      [bwReal, 'NOTRECODE_VERIFY_BW'],
      [dopplerReal, 'NOTRECODE_VERIFY_DOPPLER'],
      [secretReal, 'NOTRECODE_VERIFY_SECRET'],
    ] as const) {
      expect(check.requires.env).toEqual([`${prefix}_ITEM`, `${prefix}_SHA256`])
      expect(check.requires.binaries?.length).toBe(1)
      expect(check.requires.note).toContain(prefix)
    }
  })
})
