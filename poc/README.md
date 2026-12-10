# Proofs of concept

The PoCs proved each major `MUST` before the build. All of them except `interop` and the `forge-*` measurements are now packages, and their tests moved with them:

| PoC                 | Now                                               |
| ------------------- | ------------------------------------------------- |
| kernel composition  | `packages/kernel`                                 |
| hmr                 | `packages/plugin-host`                            |
| durability          | `plugins/runs`                                    |
| multiplayer         | `plugins/threads` + `packages/transport`          |
| federation          | `plugins/federation`                              |
| distributed         | `plugins/fleet`                                   |
| startup             | `apps/cli`                                        |
| deploy-cloudflare   | `deploy/`                                         |
| observability       | `plugins/observability`                           |
| web-hmr             | `apps/web`                                        |
| iroh-carrier        | PoC, pending `plugins/carrier-iroh`               |
| forge-bench         | PoC, measurement harness                          |
| claude-live-capture | PoC, capture harness for the claude-live fixtures |
| forge-snapshot      | PoC, retired by its own numbers                   |
| forge-kernel        | PoC, ceiling only, nothing ported                 |

The deleted PoCs stay readable in history (`jj file show -r <revision> poc/<name>/...`).

`interop` (JSON Schema contract manifest, a Python plugin over stdio, a Python HTTP client) remains a PoC until the cross-language plugin host becomes a package.

`iroh-carrier` (I1 of the help-link plan) measures whether `@number0/iroh` can carry sessions: it proves the binding loads under Node and Bun, the endpoint id is our own Ed25519 installation key, and two endpoints echo 1 MiB over loopback with no relay. It stays a PoC until the carrier plugin (`plugins/carrier-iroh`) lands; its README holds the numbers, the binary-size delta and the limits (no cross-NAT run yet).

`claude-live-capture` records the real `claude` stream-json CLI against a loopback model, event by event, for the long-lived Claude runtime (plans/work/claude-runtime.md S0). Its README lists what the captures proved (steer priorities, interrupt, uuid dedupe across `--resume`, background agents) and the fixtures it wrote in `plugins/agent-runtimes/test/fixtures/claude-live/`.

`forge-bench` (the paired, pinned harness and its raw results), `forge-snapshot` (the whole CLI as one pre-evaluated V8 snapshot) and `forge-kernel` (the dispatch ceiling of a forged contribution chain) answer one question the boot work leaves open: what a profile-specialised CLI could still buy once `bench/forge` has narrowed what a command boots. The short answer is nothing worth a build step — the shipped Bun bytecode binary is already 2.3× faster than the Node bundle, the snapshot cuts heavy Node commands 19–32 % but pays ~2.3 ms per MB of blob on every start and never reaches Bun, one inlined module graph gains nothing on Bun, and forged dispatch is 11× faster per call and worth microseconds. Each directory's README holds its numbers and limits; `bench/forge/` holds the parts that did land (F1, F5).
