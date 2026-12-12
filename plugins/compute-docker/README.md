# @maocode/compute-docker

Compute provider `docker` for [@maocode/compute](../compute/README.md): a container `maocode-compute-<id>` per machine
on the local daemon (Docker, OrbStack), running the fleet worker.

1. docker runs by **absolute path** (`dockerPath`); without it or an image the provider is listed as not configured.
2. The token is passed as `-e NOTRECODE_ENROLLMENT_TOKEN` **without a value**: docker copies it from the CLI's
   environment, so it is not on a command line, in `docker events` or in shell history.
3. A loopback coordinator URL is rewritten to `hostAlias` (default `host.docker.internal`, with
   `--add-host …:host-gateway`); `null` keeps it. `cpu`/`memoryMb` map to `--cpus`/`--memory`; `image` overrides the
   default image. Destroy is `docker rm --force`.

Config: `fleet.compute.docker` (schema in `src/options.ts`). Tests: `test/docker.test.ts` (arguments, URL rewrite),
`plugins/compute/test/adapters.system.test.ts` (fake docker CLI), and the periodic real-daemon check
`pnpm run verify:periodic --only compute/docker-real` (ledger CP1; passed 2026-11-25, `verification/results/`).
