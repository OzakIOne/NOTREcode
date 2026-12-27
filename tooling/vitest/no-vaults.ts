/**
 * A test run must never touch the password manager of the person whose machine it runs on: a served scratch instance with
 * `secret-vaults` on asks every vault CLI it finds on `PATH` whether it is unlocked, and on a fleet host that woke the
 * owner's own 1Password and Bitwarden. `no-vaults/` holds a program of each of those names that refuses, and
 * `vitest.config.ts` puts it first on `PATH` before any worker or child starts. A test that needs a vault puts its fake in
 * front, as it always did. `tailscale` stands there too: it names this machine and every other one of its owner, and a page
 * that lists them ends up in a picture. `plugins/secret-vaults/test/host-vaults.test.ts` fails when a vault has no stand-in here.
 */
const folder = [import.meta.dirname ?? '.', 'no-vaults'].join('/')

/** The one proof that runs the real `pass`, on a scratch key and store (`pass-live.system.test.ts`), asks for it by name. */
const optIn = 'NOTRECODE_PASS_LIVE'

/** The `PATH` a test run gets: the stand-ins first, once, also when a test starts a vitest of its own. */
const pathFor = (env: Readonly<Record<string, string | undefined>>): string => {
  const path = env['PATH'] ?? ''
  if (env[optIn] === '1' || path.split(':')[0] === folder) return path
  return path === '' ? folder : `${folder}:${path}`
}

export const NoVaults = { folder, pathFor } as const
