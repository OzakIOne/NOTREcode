# @maocode/compute-local

Compute provider `local` for [@maocode/compute](../compute/README.md): each machine is a directory under `homeRoot`
(default `$TMPDIR/maocode-compute/<id>`) and a fleet worker on this machine.

1. `localComputePlugin(options)` — a `worker-main.ts` OS process per machine (`nodePath`, default this Node), detached
   in its own process group, the one-time token in `NOTRECODE_ENROLLMENT_TOKEN`, stderr to `<machine>/worker.log`.
   Destroy kills the group and removes the directory. Options: `nodePath`, `workerMain`, `homeRoot`,
   `costMicrosPerHour` (0), `tools` (`node`). A relative `nodePath` makes the provider not configured, with a hint.
2. `inProcessComputePlugin(options)` — the same provider with the worker as a fiber in this process: no Node boot per
   machine, for tests and single-process setups.

Config: `fleet.compute.local` (on whenever `fleet.compute.enabled`). Honours `cpu` (slots), `labels`, `idleTtlMs`.
Tested by `plugins/compute/test/compute.test.ts` (in-process) and `plugins/compute/test/adapters.system.test.ts`
(real process: joins with the token from its environment, gone after release).
