import { SecretBackendFailure, type SecretBackend } from '@maocode/runtime-contracts/secret-backends'
import { Effect } from 'effect'

/** What Windows has instead, per the plan: the Credential Manager API from an opt-in plugin, or the file store. */
const next =
  'Use the plain file backend (`mao config set secret-stores.writeTo file`), or set the key in the server’s environment: `setx NOTRECODE_SECRET_<ALIAS> <value>`. The Credential Manager backend is a later opt-in plugin.'

/**
 * Windows' row only: it names the Credential Manager, reports `unsupported`, and refuses every read. `cmdkey` can write
 * a credential but cannot read one back, so there is no honest command to run yet; a read fails rather than reporting
 * that the alias is not stored (rule 10).
 */
export const wincredBackend: SecretBackend = {
  id: 'wincred',
  label: 'the Windows Credential Manager',
  kind: 'os',
  order: 10,
  platforms: ['win32'],
  probe: Effect.succeed({ state: 'unsupported' as const, location: 'the Windows Credential Manager', next }),
  get: alias => Effect.fail(new SecretBackendFailure({ backend: 'wincred', message: `${alias} cannot be read from the Credential Manager yet`, hint: next })),
  names: Effect.fail(new SecretBackendFailure({ backend: 'wincred', message: 'the Credential Manager cannot be listed yet', hint: next })),
}
