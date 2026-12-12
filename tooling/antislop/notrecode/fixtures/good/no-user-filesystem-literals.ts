import { directoryEnvironment, installationConfigDirectoryOf } from '@notrecode/runtime-contracts/installation-directories'
import { Effect } from 'effect'

/** The platform config directory, and a hint that names a variable a person sets instead of one machine's home. */
export const configRoot = Effect.map(directoryEnvironment, env => {
  const root = installationConfigDirectoryOf({ env, platform: 'linux', path: { join: (...parts: ReadonlyArray<string>) => parts.join('/') } as never })
  return root ?? '<home>/.config/notrecode'
})

export const hint = 'Pass a profile directory such as $DSH_HOME/profiles/web'
