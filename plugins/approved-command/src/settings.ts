import { Schema } from 'effect'

/**
 * What a request may name: the machines a person set up, each with the ssh name it is reached by. The list of services a
 * machine may restart lives in the helper there, never here.
 */

/** A machine name: the settings key, the window's pinned name and the helper's `machine:` all say this one word. */
const machineNamePattern = /^[a-z0-9][a-z0-9-]{0,62}$/u

/**
 * What ssh dials: `me@box`, or a `Host` alias from `~/.ssh/config`. A word starting with `-` would reach the ssh client
 * as one of its own options (`-oProxyCommand=…`), so the pattern allows `-` only after the first character.
 */
export const sshNamePattern = /^[A-Za-z0-9@._][A-Za-z0-9@._-]*$/u

export const MachineName = Schema.String.check(Schema.isPattern(machineNamePattern)).annotate({
  description: 'A machine name: lower-case letters, digits and `-`, starting with a letter or digit (at most 63).',
})

export const SshName = Schema.String.check(Schema.isPattern(sshNamePattern), Schema.isMaxLength(255)).annotate({
  description: 'What ssh dials: `me@box`, or a `Host` alias from `~/.ssh/config`. It never starts with `-`.',
})

/** One machine's setting: how to reach it. Nothing else: the programs are not settings. */
const MachineSetting = Schema.Struct({ ssh: SshName })
type MachineSetting = typeof MachineSetting.Type

export const ApprovedCommandConfig = Schema.Struct({
  machines: Schema.optionalKey(
    Schema.Record(Schema.String, MachineSetting).annotate({
      description:
        'The machines a request may name, each with the ssh name it is reached by. `notre approved-command prepare …` saves one; `notre approved-command remove --machine <name> --yes` takes it away.',
    }),
  ),
})
export type ApprovedCommandConfig = typeof ApprovedCommandConfig.Type

/** The machines as `setup` reads them: a plain map, keyed by the name a request names. */
export type MachineSettings = Readonly<Record<string, MachineSetting>>

export const settingsOf = (config: ApprovedCommandConfig = {}): MachineSettings => config.machines ?? {}
