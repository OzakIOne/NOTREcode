import { Record } from 'effect'
import { envKey } from './environment.ts'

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
      ...Record.filter(options.env, (_, name) => !describesProcess(name)),
      NOTRECODE_HOME: options.home,
      NOTRECODE_PROFILE: options.profile === '' ? undefined : options.profile,
    },
  })
