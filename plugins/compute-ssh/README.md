# @maocode/compute-ssh

Compute provider `ssh` for [@maocode/compute](../compute/README.md): a machine is a directory on a configured host
(`<homeRoot>/<id>`, default `.maocode-compute/<id>`) and a worker started there over ssh.

1. ssh runs by **absolute path** (`sshPath`), `BatchMode=yes`, never through a local shell; a bare name or no hosts
   leaves the provider listed as not configured with the fix in its hint.
2. The one-time token is written to **ssh's stdin** and read by the remote shell (`read -r`) into the worker's
   environment: it is on neither command line (`SshScripts.start`).
3. `spec.region` picks a host with that region; `installCommand` runs once per machine; `workerCommand` defaults to
   `mao worker join {url}`. Destroy kills the worker by pid file and removes the directory (`SshScripts.stop`).
4. Cost: the host's `costMicrosPerHour`.

Config: `fleet.compute.ssh` (`enabled`, `sshPath`, `hosts[]`, `connectTimeoutSeconds`, `tools`; schema in
`src/options.ts`). Tests: `test/ssh.test.ts` (quoting of hostile paths and labels) and
`plugins/compute/test/adapters.system.test.ts` (a fake ssh script runs the remote script locally; the token never
appears in any argv). Real host: the periodic check `pnpm run verify:periodic --only compute/ssh-real` (plans/17 CP2)
bundles the worker, copies it over scp and provisions on `NOTRECODE_VERIFY_SSH_TARGET`; passed 2026-11-25 on a Raspberry Pi 4.
