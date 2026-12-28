/**
 * The one command the person runs on the machine as root, built as plain text: a new root-only folder, the files copied
 * into it as root, every sum checked by `sha256sum`, then `install.sh` from that folder, and finally the private folder
 * removed as the person. It holds no single quote inside the `sudo sh -c '…'` part.
 */
export interface InstallCommandInput {
  readonly machine: string
  readonly user: string
  readonly uid: string
  readonly services: ReadonlyArray<string>
  readonly folder: string
  /** The files in copy order, under the names the installer reads them by. */
  readonly files: ReadonlyArray<string>
  readonly sums: ReadonlyArray<{ readonly name: string; readonly sum: string }>
}

export const installCommand = (input: InstallCommandInput) => {
  const units = input.services.map(service => `--unit ${service}`).join(' ')
  return [
    "sudo sh -c 'set -eu",
    'd=$(mktemp -d /var/tmp/notrecode-approved-command.XXXXXXXX)',
    'trap "rm -rf $d" EXIT',
    'trap "exit 129" HUP',
    'trap "exit 130" INT',
    'trap "exit 143" TERM',
    ...input.files.map(name => `cp ${input.folder}/${name} "$d"/`),
    'cd "$d"',
    'sha256sum -c - <<SUMS',
    ...input.sums.map(each => `${each.sum}  ${each.name}`),
    'SUMS',
    `sh install.sh --machine ${input.machine} --user ${input.user} --uid ${input.uid} ${units}' && rm -rf -- ${input.folder}`,
  ].join('\n')
}
