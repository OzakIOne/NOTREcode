import { Shell } from '@maocode/compute/shell'
import { Redacted } from 'effect'

/** Node 24 from nodejs.org for the server's architecture, unpacked into /usr/local (curl and xz ship with the images). */
export const installNode = [
  'case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) echo "unsupported arch $(uname -m)" >&2; exit 1 ;; esac',
  'tarball=$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep -o "node-v24[^ ]*-linux-$arch.tar.xz" | head -n 1)',
  'curl -fsSL "https://nodejs.org/dist/latest-v24.x/$tarball" | tar -xJ -C /usr/local --strip-components=1',
].join('\n')

/** Hetzner refuses user data above 32 KiB. */
export const userDataLimit = 32 * 1024

/**
 * The cloud-init user script: install, then run the worker as a systemd unit whose token comes from a root-only
 * environment file that is deleted once the unit started (`Type=exec`: `systemctl start` returns after the exec, so
 * the environment was read). The token is never on a command line and the script runs without `set -x`, so cloud-init's
 * log does not see it; it is one-time and bound to this machine id, so the copy Hetzner keeps in the server's metadata
 * cannot enroll anything once the worker joined.
 */
export const userData = (input: {
  readonly machineId: string
  readonly install: string
  readonly command: ReadonlyArray<string>
  readonly flags: ReadonlyArray<string>
  readonly token: Redacted.Redacted<string>
}) => {
  const home = `/opt/maocode/${input.machineId}`
  const unit = [
    '[Unit]',
    'Description=maocode fleet worker',
    'After=network-online.target',
    'Wants=network-online.target',
    '[Service]',
    'Type=exec',
    `WorkingDirectory=${home}`,
    `EnvironmentFile=-${home}/worker.env`,
    `ExecStart=${[...input.command, ...input.flags].map(Shell.quote).join(' ')}`,
    'Restart=no',
    '[Install]',
    'WantedBy=multi-user.target',
  ].join('\n')
  return [
    '#!/bin/sh',
    'set -eu',
    'umask 077',
    `mkdir -p ${Shell.quote(home)}`,
    `cd ${Shell.quote(home)}`,
    `printf 'NOTRECODE_ENROLLMENT_TOKEN=%s\\n' ${Shell.quote(Redacted.value(input.token))} > worker.env`,
    'export PATH="/usr/local/bin:$PATH"',
    input.install,
    `cat > /etc/systemd/system/maocode-worker.service <<'NOTRECODE_UNIT'`,
    unit,
    'NOTRECODE_UNIT',
    'systemctl daemon-reload',
    'systemctl start maocode-worker.service',
    'rm -f worker.env',
    '',
  ].join('\n')
}
