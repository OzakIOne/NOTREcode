# Effect audit — requirements channel, Layers, errors, type holes (2026-12-01)

Status: read-only audit of `main@origin` `jj:2cb894e3c4cc` (2026-12-01). Six parallel auditors used one shared brief (kernel+runtime+transport, plugins A–L, plugins M–Z, CLI+TUI+setup, web+web-plugin+docklayout, tooling), with ast-outline, grep and reads only. No tests, typecheck or lint ran. The lead re-read the evidence lines for every high-impact finding: `transport/src/server.ts:844`, `stream-hub.ts:167`, `events-bus/src/bus.ts:352`, `agent-loop/src/plugin.ts:128`, `agent-runtimes/src/plugin.ts:113`, `web/kernel-client.ts:13`, `runs-plugin.ts:699-702`, `docklayout/src/ui/sources.ts:57-60`, `team/src/feed.ts:27-31`, `cli/src/turn.ts:280`, `instructions/src/discovery.ts:345`, `web/ui-control/run-command.ts:28` and `runtime/src/profiles.ts:515`. Orders: [next-twenty-e8.md](next-twenty-e8.md) (`E<n>`).

## Verdict

The codebase is clean on the cheap tells: 0 `as any`, 0 `as unknown as`, and 0 un-allowlisted `node:*` imports. No `Layer.fresh` or `Context.Tag`/`GenericTag` appears. `ManagedRuntime` appears only at the SDK entry boundary, and Schema-less `JSON.parse` appears only in documented child runners and benches. The debt sits in five structural patterns:

1. **Hidden requirements.** Platform services (Digest, HttpClient, Dns, Terminal, WebSocket constructor, Node crypto/sockets) are built or provided inside plugins and commands (~35 sites), so `R = never` while the code is hard-wired to WebCrypto/fetch/Node. Optional services use `serviceOption` with silent fallbacks (`EventBuses.resolve`, instructions FileSystem). Process-global singletons hold page and runtime state (`pageClient`, `shellChannel`, `peerRedactor`, `plugin-api-registry`).
2. **Defects for domain errors.** `orDie`/`Effect.die` turn recoverable failures (child run gone, workspace row missing, missing default environment, disk write, federation without threads) into defects. That loses the hint and counts against hot-reload probation (Architecture rule 6). About 60 `Effect.promise` sites wrap rejecting promises (dynamic imports, gzip, Vite build, connect).
3. **Swallowed causes.** `catchCause(() => void|default)` and bare `Effect.ignore` on state-changing writes, audit rows, rollbacks and turn followers. Effect 4.1 `Effect.ignore({ log })` has 0 uses.
4. **Stringly boundaries.** `invokeEncoded('<literal>', …)` plus hand-copied output Schemas (~160 sites across plugins, CLI and web). The encoded kernel boundary is typed `unknown`. The Module/Frame plugin API (`invoke(operation: string, input: Json) => Effect<Json, unknown>`) builds a stand-in `query` contract per call. `IslandParams` is a `Record<string,string>` read by hand. Eight `ui-metadata.ts` files duplicate the `PanelKind` contract.
5. **Rule drift.** `Effect.fn` is rare: about 3,600 arrow `Effect.gen` sites against about 250 `Effect.fn`. 16 `Data.TaggedError` and 6 `extends Error` classes remain. The `node:*` allowlist in `no-node-imports.test.ts` names three host adapters that AGENTS.md does not list.

## Ranked findings → orders

| #   | Finding                                                                                                                      | Impact | Cat            | Evidence                                                                                                                              | Order                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 1   | HTTP `/invoke` and shared streams send `Cause.pretty` (stack, paths) to remote callers                                       | high   | Error/security | packages/transport/src/server.ts:844, stream-hub.ts:167                                                                               | E1                                                 |
| 2   | `EventBuses.resolve()` without a provided bus gives each plugin a private bus; agent-runtimes events can miss agent-loop     | high   | R              | plugins/events-bus/src/bus.ts:352,363; agent-loop/src/plugin.ts:128; agent-runtimes/src/plugin.ts:113                                 | E2                                                 |
| 3   | Child-run, workspace and config errors raised as defects                                                                     | high   | Error          | plugins/runs/src/runs-plugin.ts:699-702; workspace-jj/src/workspaces.ts:793,1344,1348; tools-core/src/shared-server-environment.ts:41 | E3                                                 |
| 4   | Docklayout `Invoke` and stores erase errors to `unknown`/`string`; web remedies keyed by string tags                         | high   | Error          | packages/docklayout/src/store.ts:12-27; web-plugin/src/errors.ts:16-53                                                                | E4                                                 |
| 5   | Module/Frame API: stringly invoke with a per-call `query` stand-in contract, duck-typed module, half-Schema frame protocol   | high   | TypeHole       | packages/docklayout/src/ui/sources.ts:31,57-60,78-84,151,210                                                                          | E5                                                 |
| 6   | Global `pageClient` Deferred bypasses `KernelClient`; streams claim `R = never` and hang without a client                    | high   | R              | apps/web/src/web/kernel-client.ts:13; views/mention-composer.ts:317                                                                   | E7                                                 |
| 7   | CLI turn followers `catchCause(() => void)`: partial transcript, exit 0                                                      | high   | Error          | apps/cli/src/turn.ts:280,318,401                                                                                                      | E13                                                |
| 8   | CLI provides FetchHttpClient ×6 and Digest ×5 inside functions                                                               | high   | R/Layer        | apps/cli/src/served.ts:98; remote.ts:270; disk-config.ts:16 …                                                                         | E14                                                |
| 9   | TUI connect rejections become defects in a never-failing lazy connection                                                     | high   | Error          | apps/tui/src/main.ts:34-44; lazy-connection.ts:8                                                                                      | E15                                                |
| 10  | Stringly cross-plugin calls with local copies of owner Schemas (plugins)                                                     | high   | TypeHole       | plugins/pools/src/plugin.ts:89-97,328; reviews-plugin.ts:63,147; webmcp/src/bridge.ts:88                                              | E11                                                |
| 11  | Plugins build Digest/HttpClient/crypto layers in `setup` (~15)                                                               | high   | R/Layer        | plugins/artifacts/src/plugin.ts:269-307; inbox/src/web-push/plugin.ts:164; fleet/src/plugin.ts:689                                    | queued Q1 (needs `RuntimeServices`, owned by E2)   |
| 12  | Language-host callbacks run on detached root fibers with bind-time context                                                   | medium | R              | packages/language-host/src/lua.ts:119; wasm.ts:62-68; bind.ts:100                                                                     | E19                                                |
| 13  | Encoded kernel boundary typed `unknown`; undeclared error crosses as `String(error)`                                         | medium | TypeHole       | packages/kernel/src/kernel-service.ts:104; boundary.ts:20-32                                                                          | E20                                                |
| 14  | `Effect.promise` around plugin loaders and the plugin-api shim                                                               | medium | Error          | packages/runtime/src/compute-hosted.ts:19-59; plugin-api.ts:58                                                                        | E21                                                |
| 15  | `ScreenSpecs.decode` and definition-time code throw plain Error                                                              | medium | Error          | packages/cli-plugin/src/tui.ts:144; ui-control/src/command.ts:16; replay/src/scrub.ts:65                                              | E22                                                |
| 16  | A–L plugins: disk/config/missing-plugin failures as defects; audit rows silently dropped                                     | medium | Error          | plugins/fleet/src/workspace-worker.ts:166; federation/src/plugin.ts:1009; federation/src/sharing.ts:544-661                           | E23                                                |
| 17  | A–L `Effect.promise` around rejecting work (iroh load, gzip import, push)                                                    | medium | Error          | plugins/carrier-iroh/src/carrier.ts:156; config/src/portable.ts:9                                                                     | E24                                                |
| 18  | Supervisor lifecycle writes, IPC handler and plugin rollbacks behind bare `Effect.ignore`                                    | medium | Error          | plugins/processes/src/supervisor/daemon.ts:241-435; plugin-manager/src/pack-engine.ts:1327; manager.ts:559                            | E25                                                |
| 19  | `peerRedactor` process singleton via `runSync` outside the runtime ConfigProvider; web-app asset cache in a module `let`     | medium | R              | plugins/team/src/feed.ts:27-31; web-app/src/assets-source.ts:81; route.ts:123                                                         | E26                                                |
| 20  | `as Effect<…>` erases FileSystem/Path from instructions discovery                                                            | medium | R/TypeHole     | plugins/instructions/src/discovery.ts:345                                                                                             | E27                                                |
| 21  | Web `runSync`/`runFork` in library code: per-call controller, detached fibers                                                | medium | R              | apps/web/src/web/ui-control/run-command.ts:28; views/draft-sync.ts:163-191; page-agent.ts:145,177,230                                 | E8                                                 |
| 22  | `IslandParams` is `Record<string,string>`; seven islands read `params['threadId'] ?? ''`                                     | medium | TypeHole       | packages/web-plugin/src/island.ts:6; islands/review-component.ts:62                                                                   | E6 (apps/web islands; plugin `ui/*` readers later) |
| 23  | Web chunk loads, mermaid and catalog fetch through `Effect.promise`/raw fetch                                                | medium | Error          | apps/web/src/web/views/markdown-view.ts:36; discover-component.ts:102; onboarding-component.ts:105                                    | E9                                                 |
| 24  | Web stringly `invokeById` with local mirrors of config/presence contracts                                                    | medium | TypeHole       | apps/web/src/web/views/profiles-component.ts:17-43,58                                                                                 | E10                                                |
| 25  | CLI stringly built-in ops with local Schemas                                                                                 | medium | TypeHole       | apps/cli/src/commands/tools.ts:17; repl-loop.ts:159; setup-web.ts:88-145                                                              | E12                                                |
| 26  | Raw-mode Terminal layer copied 4× in CLI commands, statically importing NodeTerminal                                         | medium | Layer          | apps/cli/src/cli.ts:620; commands/tui.ts:26; replay.ts:24; thin-tui.ts:33                                                             | E16                                                |
| 27  | TUI replay and ui-control domain errors as defects or `extends Error`                                                        | medium | Error          | apps/tui/src/replay/viewer.ts:82; recorder.ts:162; app/ui-control.ts:123                                                              | E17                                                |
| 28  | Setup page: `Cause.squash as {hint}`, untagged bridge errors, `fetch` passed as an argument, Vite build via `Effect.promise` | medium | TypeHole       | apps/setup/src/main.ts:52; bridge-client.ts:22-151; build.ts:60                                                                       | E18                                                |
| 29  | Eight `ui-metadata.ts` duplicate the PanelKind contract                                                                      | low    | TypeHole       | plugins/drop/src/ui-metadata.ts:10 (+7)                                                                                               | E28                                                |
| 30  | Error channels typed `unknown` on internal seams (drop store, run scope, step runner…)                                       | low    | TypeHole       | plugins/drop/src/store.ts:230; runs/src/run-scope.ts:45-119                                                                           | E29                                                |
| 31  | `catchCause` collapses defects in runtime packages and CLI/TUI probes                                                        | low    | Error          | packages/runtime-contracts/src/notifications.ts:410,437; cli/src/shared-server/projects.ts:71                                         | E30                                                |
| 32  | Same in plugins (portals mux/publish, relay, codex app-server reader, compute, agent-mail)                                   | low    | Error          | plugins/portals/src/mux.ts:290; agent-runtimes/src/protocol-codex-app-server.ts:302-349                                               | E31                                                |
| 33  | `Data.TaggedError` where the rule asks for `Schema.TaggedError`                                                              | low    | Rule           | packages/replay/src/archive.ts:28,33; plugins/relay/src/carrier.ts:31-74                                                              | E32                                                |
| 34  | Casts after hand-written discriminants; `parseSince` throws; `safeRelative` hand validation; `commandInput` cast             | low    | TypeHole       | plugins/code-intel/src/refactor.ts:387,423; activity/src/since.ts:15; ui-control/src/input.ts:14                                      | E33                                                |
| 35  | Web plain `Error` classes and throws in Effect paths                                                                         | low    | Rule           | apps/web/src/web/ui-control/commands.ts:98; sandbox/viewer.ts:249                                                                     | E34                                                |
| 36  | TUI views keep screen state in module `let`s                                                                                 | low    | R              | plugins/references/src/tui/references.ts:36 (+3)                                                                                      | E35                                                |
| 37  | Tooling: `Effect.promise` around vitest/rolldown, plain `Error` lock failures                                                | medium | Error          | tooling/cache/cache.ts:172-203; fleet-lead/lock.ts:63-83                                                                              | E36                                                |
| 38  | Verification/land: hand JSON decode, nested `runPromise`, `hasSelector` swallows a decode error                              | low    | TypeHole/Error | verification/src/checks/machine-handoff.ts:31-50; scratch/drive.ts:307; tooling/land/gates.ts:562                                     | E37                                                |
| 39  | `node:*` allowlist drift; `@effect/platform-node` used in plugin library modules                                             | low    | Rule           | packages/transport/test/no-node-imports.test.ts:14-18; plugins/carrier-lan/src/carrier.ts:7                                           | E38                                                |
| 40  | `Effect.fn`/spans rare (~3,600 arrow `Effect.gen` vs ~250 `Effect.fn`)                                                       | low    | Rule           | land/jj.ts (20), runs-plugin.ts (53), cli shared-server (54)                                                                          | E39 (ratchet + first unit)                         |

## Queued (real, but blocked by an E-order's Own; next batch)

1. **Q1. Platform crypto/HTTP in `RuntimeServices`.** Add `Digest`, `SecureRandom`, `Mac`, `HttpClient` and `Dns` to `RuntimeServices` (packages/runtime/src/builtins.ts:85) and the profile platform layer (profiles.ts:327,568). Then delete the ~15 `Layer.build(Digest.layerWebCrypto)`/`FetchHttpClient.layer` copies in plugins (artifacts, inbox web-push, fleet, code-intel, checkpoints, compute-microvm, ai-accounts, drop, invites, decide, backlog, keep-awake, compute-hetzner), the runtime-internal copies (runtime-plugin.ts:198, backup-plugin.ts:71, doctor-plugin.ts:430 `nodeDns`, elsewhere-server.ts:109,130, capability-builtins/src/builtins.ts:49), and the per-call `cryptoLayer`/`relayCryptoLayer` in pools, task-collab, relay and portals. Blocked: E2 owns builtins.ts.
2. **Q2. `resolveSecret`/`http?`/`store?` options → `Secrets`/`HttpClient`/`ConfigStore` from R.** `Secrets` is already in `RuntimeServices`. Sites: inbox/src/web-push/plugin.ts:34, backlog/src/plugin.ts:44, trackers/linear.ts:79, compute-hetzner/src/plugin.ts:15, config/src/plugin.ts:41. Blocked: the option is filled at runtime/src/builtins.ts:573 (E2).
3. **Q3. Plugin-host trust/secrets/settings callbacks as `Context.Service`.** Sites: plugin-host.ts:50,106,108,194 and closure.ts:54. Provided at profiles.ts:533. Blocked: needs profiles.ts after Q1.
4. **Q4. `PluginApiModules` registry as a service.** Sites: runtime/src/plugin-api-registry.ts:8, sdk/src/local.ts:22, cli/src/start.ts:24. Blocked: E14 owns start.ts and E21 owns plugin-api.ts.
5. **Q5. Loader `Effect.promise` sites in profiles.ts/builtins.ts.** Sites: profiles.ts:164,188-190,533,542 and builtins.ts:576. Reuse E21's helper.
6. **Q6. Web lazy children `any` requirements and the replay `as Effect<never>`.** Sites: entry.ts:171, replay/page.ts:195. Blocked: E7 owns entry.ts.
7. **Q7. Web silent catch-alls narrowed to `OperationNotFound | OperationDenied`.** Sites: usage-component.ts:90, portals-component.ts:124, shared-composer.ts:46, theme-part.ts:121. Needs E4's typed `E`.
8. **Q8. `pageRegistry`/toast singletons and the shared `lastRows` memo.** Sites: page-registry.ts:9, toast.ts:8, thread-view-part.ts:815. Blocked: E7 owns entry.ts (where the services would be provided) and E9 owns thread-view-part.ts. Also covers `SlotItemGone extends Error` (slot-items.ts:14) and the unbounded child caches (slot-items.ts:19, children.ts:33).
9. **Q9. Optional plugin-dependency `invokeEncoded('<literal>')` remainder (~60 sites) plus an ast-grep ratchet rule.** Do this after E11 proves the contract-subpath pattern.
10. **Q10. Tooling: services passed as plain arguments.** Sites: land/main.ts:77,102, land/queue.ts:60, measure-scratch-memory.ts:219-273, evals/tool-search/run.ts:56. Style only; batch it with Q9.
11. **Q11. Members/team `hashCode` through `crypto.subtle`.** Sites: members/src/plugin.ts:99, team/src/plugin.ts:78. Fold into Q1. E2 owns members/plugin.ts and E26 owns team/plugin.ts.

Not ordered:

1. Setup page state moved into an XState actor (cli-tui-11). That is a lifecycle redesign, not a type fix, so it needs a plan row first.
2. Documented best-effort reads (`orElseSucceed` around `exists`/`readFile`).
3. Probation-metering `Effect.die` in the plugin-host isolation code (intentional).
4. Kernel erasure casts with SAFETY notes (kernel/src/erase.ts:22, codecs.ts:25, sdk/client.ts:102).

## Counts

1. Raw slice findings: 71 (krt 13, PAL 13, PMZ 11, cli-tui 13, web 14, tooling 7), merged into 40 ranked rows.
2. Impact: 11 high, 19 medium, 10 low.
3. Category (primary): R 10, Layer 2, Error 15, TypeHole 10, Rule 3.
4. Orders: 39 (E1–E39), plus 11 queued and 4 not ordered.

## Per-slice evidence

The auditors' findings follow verbatim (path:line, why, fix, own, failing-first). The orders above cite them by id (krt-n, PAL-n, PMZ-n, cli-tui-n, web-n, tooling-n).

### Appendix — kernel-runtime-transport

#### Effect audit — kernel-runtime-transport

Scope: packages/{kernel,runtime,runtime-contracts,transport,host,plugin-host,language-host,sdk,storage,capability-builtins,cli-plugin,conformance,replay,ui-control,agent-runtime-contracts,discover-ui,design} @ main@origin 2cb894e3. Read-only; grep + reads, no tests run.

##### krt-1. Defect text (Cause.pretty) is sent to remote callers (impact: high; category: Error)

- Evidence: packages/transport/src/server.ts:844 — `Effect.catchCause(cause => … respond(500, { _tag: 'InternalError', message: Cause.pretty(cause) }))` on `POST /invoke`
- Evidence: packages/transport/src/stream-hub.ts:167 — `new OperationFailed({ …, error: { message: …, cause: Cause.pretty(cause) } })` fanned out to every stream subscriber
- Why it matters: stack traces, file paths and defect messages (which can embed inputs) leak to any authenticated remote/guest caller; the wire shape is an untyped ad-hoc object, not a WireError.
- Fix: log the cause once (`Effect.logError('http invoke defect', cause)` with correlationId), answer a typed `InternalError` Schema.TaggedError carrying only `correlationId` + hint (`mao traces get <id>`); same in stream-hub `errorOf`.
- Own: packages/transport/src/server.ts, packages/transport/src/stream-hub.ts, packages/transport/src/protocol.ts (InternalError schema), packages/transport/test/
- Failing-first: transport test — operation impl `Effect.die(new Error('at /secret/path'))` via HTTP `/invoke` and via a shared stream; assert response/frame body contains neither `/secret/path` nor `   at`.

##### krt-2. Language-host runs nested kernel calls on detached root fibers (impact: medium; category: R)

- Evidence: packages/language-host/src/lua.ts:119 — `__invoke` → `Effect.runPromise(… request.callbacks(…))`
- Evidence: packages/language-host/src/wasm.ts:62 — `Effect.runSync(…decodeJson…)`; :64 `Effect.runSyncExit(reply(…))`; :68 `await Effect.runPromise(reply(…))`
- Evidence: packages/language-host/src/bind.ts:100,112 — callbacks re-provide a `Context` captured at bind time, not the calling fiber's
- Why it matters: interrupting/timing out the outer contribution call does not interrupt the kernel callback (orphan invocations keep running), and the callback's spans/logs/CurrentInvocation come from the bind-time context instead of the in-flight call.
- Fix: in `transport.call`, take the per-call runtime (`const runPromise = yield* FiberSet.makeRuntimePromise<…>()` inside a call-scoped FiberSet, or `Effect.runPromiseWith(yield* Effect.context())`) so callbacks are children of the call and are interrupted with it; drop the captured `context` field from `callbacksFor`.
- Own: packages/language-host/src/lua.ts, packages/language-host/src/wasm.ts, packages/language-host/src/bind.ts, packages/language-host/test/lua.test.ts
- Failing-first: lua contribution whose script invokes a kernel op that sleeps with an `Effect.onInterrupt` Deferred; interrupt the outer `kernel.invoke`; assert the Deferred completes (fails today).

##### krt-3. Encoded kernel boundary typed `unknown` instead of `Schema.Json` (impact: medium; category: TypeHole)

- Evidence: packages/kernel/src/kernel-service.ts:104-105 — `invokeEncoded … => Effect.Effect<unknown, WireError>`, `streamEncoded … Stream<unknown, WireError>` although boundary.ts:15-16 `encodeOutput` produces JSON
- Evidence: packages/sdk/src/connection.ts:17, packages/transport/src/client.ts:77, packages/replay/src/scheduler.ts:103 — same `unknown` copied into every channel
- Evidence: packages/plugin-host/src/requires-install.ts:320 — `kernel.invokeEncoded(…).pipe(Effect.orElseSucceed(() => undefined))` then re-decoded; failure reason swallowed
- Evidence: packages/kernel/src/boundary.ts:20-21,32 — `isKernelError` hand-checks `_tag` strings; an undeclared operation error crosses as `String(error)`
- Why it matters: every stringly-typed caller (`invoke(operation: string, input: Json)`) gets `unknown` back and must re-decode or cast; the String() fallback turns a tagged error into `[object Object]`/message text.
- Fix: type `encodeOutput` as `Effect<Schema.Json>` and the `invokeEncoded`/`streamEncoded`/`invokeById` signatures as `Schema.Json`; replace `isKernelError` with `Schema.is(InvokeError union)`; encode an undeclared error via `Schema.Defect`'s JSON form instead of `String`.
- Own: packages/kernel/src/kernel-service.ts, packages/kernel/src/boundary.ts, packages/kernel/src/kernel.ts, packages/sdk/src/connection.ts, packages/transport/src/client.ts, packages/replay/src/scheduler.ts, packages/plugin-host/src/requires-install.ts
- Failing-first: type-level: `const x: Effect.Effect<Schema.Json, WireError> = kernel.invokeEncoded('a', {})` fails to compile today; runtime: an op without `error` schema failing with a TaggedError yields `OperationFailed.error` with `_tag` preserved.

##### krt-4. Plugin host receives services as option callbacks with `unknown` errors (impact: medium; category: R)

- Evidence: packages/plugin-host/src/plugin-host.ts:50 — `sourceTrust?: (source) => Effect.Effect<boolean, unknown>`
- Evidence: packages/plugin-host/src/plugin-host.ts:106,108 — `resolveSecret?: (ref) => Effect<string, unknown>`, `settingsOf?: (id) => Effect<Json | undefined, unknown>` (repeated in isolation/isolated-plugin.ts:57,59)
- Evidence: packages/plugin-host/src/closure.ts:54,56 — `read`/`hash` as `Effect<string, unknown>` instead of FileSystem/Digest in R
- Evidence: packages/plugin-host/src/plugin-host.ts:194 — `trustOf(source).pipe(Effect.catchCause(() => Effect.succeed(false)))`: any failure or defect silently = untrusted, no log
- Why it matters: Secrets/config/trust dependencies are invisible in R (R = never), the composition root can forget one with no type error, and `unknown` errors force blanket swallowing.
- Fix: `Context.Service` tags `PluginSourceTrust`, `PluginSettings`; require runtime-contracts `Secrets` (typed `SecretNotFound`) in R of `makePluginHost`; provide them once in runtime/profiles.ts:533; log the trust failure cause before treating it as untrusted.
- Own: packages/plugin-host/src/plugin-host.ts, packages/plugin-host/src/isolation/isolated-plugin.ts, packages/plugin-host/src/closure.ts, packages/runtime/src/profiles.ts, packages/plugin-host/test/trust.test.ts
- Failing-first: type-level: `makePluginHost({…})` without a `PluginSourceTrust` layer must not be runnable (`Effect<…, …, PluginSourceTrust>`); runtime: trust check that dies emits a warning log (captured via test logger).

##### krt-5. Platform layers provided deep inside library code (impact: medium; category: Layer)

- Evidence: packages/runtime/src/runtime-plugin.ts:198 — `contractManifest(operations).pipe(Effect.provide(Digest.layerWebCrypto))` inside the `operations.contracts` impl (per call)
- Evidence: packages/runtime/src/profiles.ts:327,568; packages/runtime/src/backup-plugin.ts:71 (`Layer.build(Digest.layerWebCrypto)`); packages/conformance/src/isolation.ts:130 — Digest provided locally (5 sites)
- Evidence: packages/runtime/src/doctor-plugin.ts:430 + lazy-dns.ts:32 — `Effect.provide(nodeDns)` hard-wires `@effect/platform-node/NodeDns` in a plugin
- Evidence: packages/runtime/src/elsewhere-server.ts:109,130 — `FetchHttpClient.layer` default provided per probe call; packages/capability-builtins/src/builtins.ts:49 same
- Why it matters: violates "provide platform layers once at the entry point" / runs-anywhere: workerd/browser builds import Node DNS, tests cannot substitute Digest/Dns/HttpClient, and layers are rebuilt per call outside the shared MemoMap.
- Fix: put `Digest.Digest`, `Dns.Dns`, `HttpClient.HttpClient` in the R of these functions; provide `Digest.layerWebCrypto`, `nodeDns`, `FetchHttpClient.layer` once in the `local()`/`server()` profile layers (profiles.ts) next to `NodeServices.layer`.
- Own: packages/runtime/src/runtime-plugin.ts, packages/runtime/src/profiles.ts, packages/runtime/src/backup-plugin.ts, packages/runtime/src/doctor-plugin.ts, packages/runtime/src/elsewhere-server.ts, packages/capability-builtins/src/builtins.ts, packages/conformance/src/isolation.ts
- Failing-first: test providing a counting `Digest` test layer to `local()`; call `operations.contracts` twice; assert the counting digest was used (today the hard-coded WebCrypto layer bypasses it).

##### krt-6. `Effect.promise` around dynamic imports and user promises that can reject (impact: medium; category: Error)

- Evidence: packages/runtime/src/compute-hosted.ts:19,30,34,38,42,56,59 — `Effect.promise(() => loadPlugin('@maocode/compute-…'))`
- Evidence: packages/runtime/src/profiles.ts:164,188-190,533,542 — fleet/federation/relay/plugin-host/language-host imports
- Evidence: packages/runtime/src/secrets-catalog.ts:252-253; packages/runtime/src/builtins.ts:576-577; packages/runtime/src/server.ts:255
- Evidence: packages/runtime/src/plugin-api.ts:58 — `Effect.promise(registered)`: host-supplied loader, already has `PluginApiShimFailed` to map to
- Why it matters: ~25 sites; a missing/broken optional package becomes an untyped defect with no recovery hint (golden rule 11), and can crash boot instead of disabling one built-in.
- Fix: one helper `loadPluginEffect(name)` in plugin-loaders using `Effect.tryPromise` → `PluginPackageMissing` Schema.TaggedError `{ package, hint: 'Reinstall maocode or run mao doctor' }`; plugin-api.ts:58 maps to `PluginApiShimFailed`.
- Own: packages/runtime/src/plugin-loaders.gen.ts (its generator), packages/runtime/src/compute-hosted.ts, packages/runtime/src/profiles.ts, packages/runtime/src/secrets-catalog.ts, packages/runtime/src/builtins.ts, packages/runtime/src/server.ts, packages/runtime/src/plugin-api.ts
- Failing-first: `preparePluginApiSource` with `registerPluginApiModules(() => Promise.reject(new Error('x')))` → expect `Exit.fail(PluginApiShimFailed)`; today `Exit.die`.

##### krt-7. Library code throws instead of failing with a tagged error (impact: medium; category: Error)

- Evidence: packages/cli-plugin/src/tui.ts:144 — `ScreenSpecs.decode` throws `new Error('the operation output does not match the screen…')` on a remote operation output (8 callers in plugins/{reviews,memory,web-app}/src/tui)
- Evidence: packages/runtime/src/builtins.ts:855 — `fromDistribution` throws on distribution.json mismatch
- Evidence: packages/replay/src/scrub.ts:65 — throws on duplicate projector
- Evidence: packages/ui-control/src/command.ts:16 — `UiCommandDefinitionError extends Error` (not Schema.TaggedError)
- Why it matters: a server/client version skew in a TUI screen is an uncaught exception with a Schema dump, no hint; thrown errors escape the E channel.
- Fix: `ScreenSpecs.decode` returns `Effect<A, ScreenOutputMismatch>` (Schema.TaggedError with hint "upgrade client and server to the same version"); convert the definition-time throws to Schema.TaggedError classes (keep throwing only at plugin declaration if intended, but typed).
- Own: packages/cli-plugin/src/tui.ts, plugins/reviews/src/tui/review.ts, plugins/memory/src/tui/memory.ts, plugins/web-app/src/tui/browsers.ts, packages/ui-control/src/command.ts, packages/replay/src/scrub.ts, packages/runtime/src/builtins.ts
- Failing-first: `ScreenSpecs.decode(RowKey, { wrong: 1 })` → expect a failed Effect with `_tag: 'ScreenOutputMismatch'`; today throws.

##### krt-8. catchCause collapses failures and defects into values silently (impact: low; category: Error)

- Evidence: packages/runtime-contracts/src/notifications.ts:410,437 — `catchCause(cause => invokeFailed(Cause.pretty(cause).split('\n')[0]))`: only the first line kept, defect not logged
- Evidence: packages/runtime/src/doctor-plugin.ts:167,176 — `Effect.catchCause(() => Effect.succeed(false))`
- Evidence: packages/plugin-host/src/plugin-host.ts:194 (see krt-4); packages/plugin-host/src/requires.ts:69 `ignoresErrors` over `Effect<boolean, unknown>`
- Why it matters: receiver defects and probe crashes disappear from traces; diagnosing a `Failed` receipt needs a rerun.
- Fix: `Effect.catch` for the typed channel; for causes, `Effect.tapCause(Effect.logWarning)` before mapping, and keep `Cause.squash` message whole.
- Own: packages/runtime-contracts/src/notifications.ts, packages/runtime/src/doctor-plugin.ts, packages/plugin-host/src/requires.ts
- Failing-first: notify receiver impl that dies with a multi-line message; assert a warning log carrying the cause is emitted (test logger).

##### krt-9. Domain errors on Data.TaggedError instead of Schema.TaggedError (impact: low; category: Rule)

- Evidence: packages/replay/src/archive.ts:28 — `ReplayLimitExceeded extends Data.TaggedError`; :33 `ReplayWriteFailed`
- Why it matters: AGENTS.md Effect rule 2; these cannot be encoded across processes/wire and carry no hint field.
- Fix: `Schema.TaggedError<…>()('ReplayLimitExceeded', { …, hint: Schema.String })`.
- Own: packages/replay/src/archive.ts
- Failing-first: `Schema.encodeUnknownSync(ReplayLimitExceeded)(new ReplayLimitExceeded(...))` round-trips (does not compile today).

##### krt-10. Module-level mutable registry set by import side effect (impact: low; category: R)

- Evidence: packages/runtime/src/plugin-api-registry.ts:8 — `let registered: PluginApiModules | undefined`
- Evidence: packages/sdk/src/local.ts:22 — `registerPluginApiModules(…)` at module top level (import side effect); apps/cli/src/start.ts:24
- Evidence: packages/plugin-host/src/plugin-host.ts:162 `let importCount`; packages/kernel/src/boot-trace.ts:17-18 (documented, acceptable)
- Why it matters: `preparePluginApiSource` (runtime/src/plugin-api.ts:50) has an invisible precondition checked only at runtime; an embedding host fails with PluginApiShimFailed instead of a type error.
- Fix: `PluginApiModules` as a `Context.Service` with a Layer provided by cli start / sdk `localRuntimeLayer`; `preparePluginApiSource` requires it in R.
- Own: packages/runtime/src/plugin-api-registry.ts, packages/runtime/src/plugin-api.ts, packages/sdk/src/local.ts, apps/cli/src/start.ts, packages/runtime/src/profiles.ts
- Failing-first: type-level: `preparePluginApiSource(dir)` has `PluginApiModules` in R.

##### krt-11. Process spawn and sub-steps without spans (impact: low; category: Rule)

- Evidence: packages/plugin-host/src/requires-install.ts:425-463 — `runStep` spawns the package manager via `Effect.fnUntraced`, no span; 9 `fnUntraced` in this file (216,236,247,281,290,298,345,426,469)
- Evidence: span coverage: plugin-host src 73 `Effect.gen` / 6 spans; replay, ui-control, sdk, cli-plugin src 0 spans
- Why it matters: AGENTS "one span per unit" for spawn/long jobs; a hung `pnpm install` step is invisible in `mao traces`.
- Fix: `Effect.fn('plugin-requirements step')` with attributes `{ step: name, binary }` on runStep; `Effect.fn('plugin-requirements install')` on runPlan.
- Own: packages/plugin-host/src/requires-install.ts
- Failing-first: requires-install test with an in-memory tracer asserting a span named `plugin-requirements step` per step.

##### krt-12. Justified-but-unchecked casts at type erasure points (impact: low; category: TypeHole)

- Evidence: packages/ui-control/src/input.ts:14 — `schema as Schema.Codec<Schema.Json, unknown>` (any Schema.Top accepted)
- Evidence: packages/sdk/src/client.ts:102,106,108 — `namespaces as Namespaces`, `call as MaocodeClient['call']`
- Evidence: packages/kernel/src/erase.ts:22, packages/kernel/src/codecs.ts:25, packages/design/src/tokens.ts:286 & preset.ts:75
- Why it matters: `commandInput` accepts a non-JSON Schema (e.g. Date) and the cast hides it until load; others are SAFETY-commented erasure.
- Fix: constrain `commandInput` to `Schema.Codec<A, Schema.Json>` (encoded side) or decode via `Schema.toCodecJson`; leave kernel/sdk erasure as is.
- Own: packages/ui-control/src/input.ts
- Failing-first: type-level: `commandInput(Schema.Date)` must not compile.

##### krt-13. node:* allowlist drifted from AGENTS.md (impact: low; category: Rule)

- Evidence: packages/host/src/node.ts:5 (`node:os`), packages/host/src/process-name.ts:2 (`node:fs` writeFileSync), packages/host/src/compile-cache.ts:2 (`node:module`) — allowlisted in packages/transport/test/no-node-imports.test.ts:14-18
- Why it matters: AGENTS.md Effect rule 5 names only transport/src/node-server.ts and codemode sandbox-runner.ts as adapters; three more exist, so the rule text under-reports the surface (each is a reasoned single-adapter disable).
- Fix: list the three host adapters in AGENTS.md rule 5 (or move them behind a `HostOs` Context.Service with a Node layer); no code change needed if documented.
- Own: AGENTS.md, packages/transport/test/no-node-imports.test.ts
- Failing-first: tooling/agents-md style check that every allowlist entry in no-node-imports.test.ts is named in AGENTS.md (fails today for 3 entries).

Counts: R 4 (krt-2,4,10 + part of 5) · Layer 1 (krt-5, 7 sites) · Error 5 (krt-1,6,7,8 + boundary String fallback in 3) · TypeHole 2 (krt-3,12) · Rule 3 (krt-9,11,13). Raw greps (src, non-test): `as unknown as` 0, `as any` 0, explicit `any` 9 (all oxlint-disabled with reason, kernel erasure), `JSON.parse` 0, `from 'node:` 4 (all allowlisted adapters), `Effect.promise(` 41, `Effect.die(` 27, `orDie` ~35, `catchCause` 23, `runPromise/runSync/runFork` 7 in library src.

Clean: every `node:*` import is a single oxlint-disabled adapter listed in no-node-imports.test.ts (see krt-13 for doc drift); no `as unknown as`/`as any`/`JSON.parse` in src; services use `Context.Service`/`Context.Reference` (no GenericTag); plugin-host isolation `Effect.die`/`orDie` are intentional defect metering for probation (isolated-plugin.ts, isolate-runner.ts) — not domain errors; ui-control memory.ts dies are programmer invariants; HomeSecrets.write die (secrets.ts:58) only reachable with a constant alias; sdk `ManagedRuntime` + `runPromise` (local.ts:132, client.ts:60) is the Promise-client entry boundary, one runtime per connection and disposed by `close`; transport/connections.ts:225 `runForkWith(context)` keeps context; capability-builtins `Layer.build` in setup is generation-scoped; storage drivers selected once and acquired via `Layer`; kernel fast path has no spans by design (rule 7); transport client.ts silent-swallow sites carry justified disables.

### Appendix — plugins-a-l

#### Effect audit — plugins a–l (acp … leftovers)

Scope: `plugins/[a-l]*/src`, tests and generated files excluded. The documented child-process entry points (`codemode/src/sandbox-runner.ts`, `dsh-compat/src/runner.ts`, `agent-browser/src/sidecar.ts`, `*-main.ts`) are excluded from the module-state and `JSON.parse` checks by design.

##### PAL-1. Plugins build their own platform layers in `setup` instead of requiring the services (impact: high; category: R/Layer)

- Evidence: `inbox/src/web-push/plugin.ts:164-171` — `Layer.build(webPushCryptoLayer)`, then `options.http` ?? `serviceOption(HttpClient)` ?? `Layer.build(FetchHttpClient.layer)`
- Evidence: `artifacts/src/plugin.ts:269-307` — `Layer.build(FetchHttpClient.layer)`, `Layer.build(Digest.layerWebCrypto, Mac…, SecureRandom…)`, `Layer.build(options.dns)`, `Layer.build(options.pinnedHttp(...))`
- Evidence: `fleet/src/plugin.ts:689` — `Layer.buildWithScope(NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom)`: Node crypto hardwired inside a plugin
- Evidence: `code-intel/src/plugin.ts:58`, `checkpoints/src/plugin.ts:65`, `compute-microvm/src/plugin.ts:677` — `Context.get(yield* Layer.build(Digest.layerWebCrypto), Digest.Digest)`. The same pattern appears in `ai-accounts/src/plugin.ts:212`, `drop/src/plugin.ts:701`, `invites/src/plugin.ts:260`, `decide/src/plugin.ts:156`, `backlog/src/plugin.ts:98` and `keep-awake/src/plugin.ts:157`, about 15 sites in total.
- Why it matters: `R` hides Digest, Mac, SecureRandom and HttpClient. Each plugin generation builds a private copy on every hot reload. The entry point cannot swap the platform (workerd, a test clock or random source, a proxying HttpClient), which breaks the "Runs anywhere" rule. `fleet` pins Node.
- Fix: yield `Digest.Digest`, `SecureRandom.SecureRandom`, `Mac.Mac`, `HttpClient.HttpClient` and `Dns.Dns` directly in `setup`, so they appear in `R`. Provide `Digest.layerWebCrypto` and the related layers, and `FetchHttpClient.layer`, once in the runtime platform layer (`packages/runtime/src/profiles.ts`). Drop the `http?`, `dns?` and `store?` Layer options.
- Own: `inbox/src/web-push/plugin.ts`, `artifacts/src/plugin.ts`, `fleet/src/plugin.ts`, `code-intel/src/plugin.ts`, `checkpoints/src/plugin.ts`, `decide/src/plugin.ts`, `backlog/src/plugin.ts`, `packages/runtime/src/profiles.ts` (then a second batch: ai-accounts, drop, invites, compute-microvm, keep-awake, compute-hetzner)
- Failing-first: type-level: `Layer.Layer.Services<typeof plugin.setup>` (or the plugin's `R`) includes `Digest.Digest` and `HttpClient.HttpClient`. Runtime: a test provides a counting `Digest` layer and asserts that `checkpoints` used it (it fails today because the plugin builds its own).

##### PAL-2. Optional `EventBus` with module-level `WeakMap` fallbacks keyed by `SqlClient` (impact: high; category: R)

- Evidence: `events-bus/src/bus.ts:352` — `const fallbacks = new WeakMap<WeakKey, EventBusShape>()`, and `resolve` uses `Effect.serviceOption(EventBus)`
- Evidence: `agent-loop/src/plugin.ts:128`, `agent-runtimes/src/plugin.ts:113` — `EventBuses.resolve()` with **no key**: without a provided `EventBus`, each plugin generation gets a fresh private bus, so agent-runtimes events never reach agent-loop subscribers.
- Evidence: `drafts/src/plugin.ts:80` (`buses` WeakMap), `inbox/src/plugin.ts:142` (`lives` WeakMap: bus plus write semaphore), `agent-loop/src/questions.ts:80` (`waiters` WeakMap of Deferreds), `drop/src/plugin.ts:699`
- Why it matters: process-global state is keyed by a service instance and lives outside any Layer or Scope. `R` hides the EventBus dependency, and tests that skip the bus get silently disconnected buses while production (`profiles.ts:515`) provides one. That is a test/production divergence.
- Fix: make `EventBus` a required `Context.Service` (yield it, so it is in `R`). Delete `EventBuses.resolve` and `fallbacks`. Move inbox `lives`, drafts `buses` and questions `waiters` into a `Layer.effect` service (for example `InboxLive` or `QuestionWaiters`) built once by the runtime, which survives reloads because the runtime owns it.
- Own: `events-bus/src/bus.ts`, `agent-loop/src/plugin.ts`, `agent-loop/src/questions.ts`, `agent-runtimes/src/plugin.ts`, `drafts/src/plugin.ts`, `inbox/src/plugin.ts`, `drop/src/plugin.ts`, `packages/runtime/src/profiles.ts`
- Failing-first: type-level: the `setup` of agent-loop and agent-runtimes requires `EventBus`. Runtime: build the kernel with both plugins and no `EventBus`, then assert that an agent-runtimes event reaches an agent-loop subscriber, or that the build fails with a missing-service error. Today it silently drops the event.

##### PAL-3. Cast that erases a service requirement (`R` forced to never) (impact: medium; category: R/TypeHole)

- Evidence: `instructions/src/discovery.ts:345-346` — `discoverInner(input, projectTrust) as Effect.Effect<DiscoveryView, InstructionsError>`, with the comment "keeps it out of the type". FileSystem and Path are read with `serviceOption`, then cast away.
- Why it matters: when FileSystem is missing, discovery silently runs without a filesystem; the type cannot say so.
- Fix: require `FileSystem.FileSystem | Path.Path` in `R` and let the kernel entry provide them, or take an explicit `Option<FileSystem>` resolved once in `setup`. Delete the cast.
- Own: `instructions/src/discovery.ts`, `instructions/src/plugin.ts`
- Failing-first: type-level: the cast is removed and `DiscoveryFor` returns `Effect<…, …, FileSystem | Path>`, which compiles only after callers provide the services.

##### PAL-4. Services and secrets passed as plain function options (impact: medium; category: R)

- Evidence: `inbox/src/web-push/plugin.ts:34` — `resolveSecret?: (ref) => Effect<string, unknown>` (the runtime peels the `Redacted`: `packages/runtime/src/builtins.ts:573`)
- Evidence: `backlog/src/plugin.ts:44,92-98`, `backlog/src/trackers/linear.ts:79`, `compute-hetzner/src/plugin.ts:15,50-58` — the same `resolveSecret` option, plus `http?: Layer`
- Evidence: `config/src/plugin.ts:41,82` — `store?: Layer.Layer<ConfigStore>`, built inside `setup`
- Why it matters: a missing resolver becomes a runtime `PushNotConfigured` instead of a missing service. The secret crosses as a plain `string` with an `unknown` error, and tests inject stubs through options that production never uses.
- Fix: add a `Secrets` `Context.Service` (from runtime or kernel) that returns `Redacted<string>` with a tagged `SecretMissing` error. Yield it where needed, and provide `ConfigStore` and `HttpClient` from the entry point.
- Own: `inbox/src/web-push/plugin.ts`, `backlog/src/plugin.ts`, `backlog/src/trackers/linear.ts`, `compute-hetzner/src/plugin.ts`, `config/src/plugin.ts`, `packages/runtime/src/builtins.ts`, `packages/runtime/src/backlog-builtin.ts`
- Failing-first: type-level: the `setup` of web-push requires `Secrets`. Runtime: a test asserts that the resolved VAPID key stays `Redacted` until signing.

##### PAL-5. Defects used for domain and IO failures (`orDie`, `Effect.die`) (impact: medium; category: Error)

- Evidence: `fleet/src/workspace-worker.ts:166-167` — a manifest path escaping the root (`Effect.die(new Error(...))`) and disk write errors (`Effect.orDie`), also at `:45,:114,:291`
- Evidence: `federation/src/plugin.ts:1009,1120,1127,1153,1160` — `Effect.die('@maocode/federation requires @maocode/threads in the same kernel')`: a configuration error with no hint
- Evidence: `federation/src/sharing.ts:407,415` — temp directory and peer-shipped file writes use `orDie`
- Evidence: `code-intel/src/diagnostics.ts:190,208` — the whole `code.diagnostics` and `code.symbols` bodies end in `.pipe(Effect.orDie)`; `config/src/service.ts:101` decodes the user's config document with `orDie`
- Evidence: `agent-mail/src/store.ts:163` (`Effect.die('mail … vanished')`), `handoff/src/plugin.ts:420`
- Why it matters: an operator-fixable failure (disk full, a missing plugin, a bad config) becomes a defect. That trips plugin probation revert (Architecture rule 6) and loses the hint (Writing plugins rule 4).
- Fix: map to the plugin's existing `Schema.TaggedError`: `FleetFailure` with a hint for the path escape and FS errors, a new `FederationRequiresThreads`/`InvalidRecord`, `CodeIntelFailure`, and `InvalidConfig` (already in `config/src/service.ts:97`).
- Own: `fleet/src/workspace-worker.ts`, `federation/src/plugin.ts`, `federation/src/sharing.ts`, `code-intel/src/diagnostics.ts`, `config/src/service.ts`, `agent-mail/src/store.ts`
- Failing-first: feed `workspace-worker` a chunk whose path is `../x` and assert `Exit.isFailure` with `_tag === 'FleetFailure'`, not a `Die` cause. Load federation without threads, call `threads.get`, and assert a tagged error with a hint.

##### PAL-6. Silent error swallowing: bare `Effect.ignore` and `orElseSucceed` (security audit writes included) (impact: medium; category: Error)

- Counts: 71 bare `Effect.ignore`, 97 `orElseSucceed`, 0 uses of `Effect.ignore({ log: … })` (Effect 4.1 supports `log`/`message`, see `effect-4.1.0/packages/effect/src/Effect.ts:4456`)
- Evidence: `federation/src/sharing.ts:544,580,605,661` — capability `audit` rows (allowed or denied) dropped silently on a storage error
- Evidence: `federation/src/sharing.ts:586,893` — a `hostRecord` failure is read as "not moved"; `:888` — an `issued` failure is read as "no grants"
- Evidence: `agent-runtimes/src/protocol-codex-app-server.ts:302,320,328,335,349` — `catchCause(() => Effect.void)` on the stdout reader also hides decode defects and interruptions
- Evidence: `compute/src/plugin.ts:269,271,312` — drain and cancel during release are ignored; `agent-mail/src/plugin.ts:196,454`
- Why it matters: audit-trail gaps on an authorization path, and lost runtime failures that `mao traces` never shows.
- Fix: audit writes either fail the guard or use `Effect.ignore({ log: 'Warn', message: 'federation audit write failed' })`. Use `Effect.ignore({ log: true })` for best-effort cleanups. Replace `catchCause(() => void)` with `catchCause(cause => Cause.hasInterruptsOnly(cause) ? void : logWarning)`.
- Own: `federation/src/sharing.ts`, `agent-runtimes/src/protocol-codex-app-server.ts`, `compute/src/plugin.ts`, `agent-mail/src/plugin.ts`
- Failing-first: with a store whose `audit` fails, call a federated op and assert a warning log (`TestLogger`) or a failed guard. Today the test records nothing.

##### PAL-7. `Effect.promise` around Promises that can reject (impact: medium; category: Error)

- Evidence: `carrier-iroh/src/carrier.ts:156` — `Effect.promise(load)`: loading the native binding can reject, which becomes a defect instead of `IrohUnavailable`
- Evidence: `carrier-iroh/src/endpoint.ts:56` — `Effect.promise(() => endpoint.close())` in a finalizer
- Evidence: `config/src/portable.ts:9` — `new Response(stream).arrayBuffer()` rejects on corrupt gzip, so a bad share string dies instead of failing with `ConfigImportInvalid`
- Evidence: `inbox/src/ui/push.ts:298` — `unsubscribe` with `pushManager` can reject
- Evidence: dynamic `import()` at `drafts/src/document.ts:54,122`, `compositions/src/format.ts:96`, `acp/src/cli/acp.ts:42`; `crypto.subtle.digest` at `dsh-compat/src/package.ts:98`, `ai-accounts/src/release-trust.ts:31` (use `effect/crypto` `Digest`)
- Why it matters: a corrupt input or a missing optional dependency becomes a defect with no recovery hint.
- Fix: `Effect.tryPromise({ try, catch: → IrohUnavailable | ConfigImportInvalid | PushDeviceFailure })`. Hashes go through `Digest.Digest` (see PAL-1).
- Own: `carrier-iroh/src/carrier.ts`, `carrier-iroh/src/endpoint.ts`, `config/src/portable.ts`, `inbox/src/ui/push.ts`, `dsh-compat/src/package.ts`, `ai-accounts/src/release-trust.ts`
- Failing-first: run `config.import` on `mao1.<valid base64url of non-gzip bytes>` and assert a `ConfigImportInvalid` failure (today it is a Die). Give the iroh carrier `load: () => Promise.reject(...)` and assert `available` is `false` or the error is `IrohUnavailable`.

##### PAL-8. Unknown error channels on internal seams (impact: low; category: Error/TypeHole)

- Evidence: `drop/src/store.ts:230` — `run: (effect: Effect<A, unknown>)`, then `asDropFailure` sniffs the tag and casts at `:157` (`error as DropFailure`)
- Evidence: `compute-local/src/plugin.ts:52` (`launch: … Effect<void, unknown, Scope>`), `ai-accounts/src/subscription-route.ts:54-55`, `agent-loop/src/mentions.ts:78`, `drop/src/cli/drop.ts:149`
- Why it matters: `SqlError` and the domain failures get erased, so `mapError` must re-detect them by shape.
- Fix: type the parameters as `Effect<A, SqlError | DropFailure>` and use `Effect.catchTag('SqlError', …)`. Use `Schema.is(DropFailure)` instead of the struct decode plus cast.
- Own: `drop/src/store.ts`, `drop/src/cli/drop.ts`, `compute-local/src/plugin.ts`, `ai-accounts/src/subscription-route.ts`, `agent-loop/src/mentions.ts`
- Failing-first: type-level: remove `unknown` and let `tsc` list the concrete error unions.

##### PAL-9. Casts after a hand-written discriminant check instead of a Schema guard (impact: low; category: TypeHole)

- Evidence: `code-intel/src/refactor.ts:387` (`requested.result as ReadonlyArray<JsonType>` after `Array.isArray`), `:423,:438` (`value as CodeAction` after `isCommand`)
- Evidence: `ai-accounts/src/maintenance-store.ts:138` — `provider as never`
- Evidence: `events-bus/src/bus.ts:132,303` — `value as A` for erased per-topic storage (justified, has a lint disable)
- Fix: decode the result with `Schema.Array(Json)` and make `isCommand` a type predicate (`value is Command`) or `Schema.is(Command)`. Widen `grant.providers` to `ReadonlyArray<string>` for the `includes`.
- Own: `code-intel/src/refactor.ts`, `ai-accounts/src/maintenance-store.ts`
- Failing-first: type-level: the casts are deleted and the code compiles.

##### PAL-10. Node-only platform imports in library modules (impact: low; category: Rule)

- Evidence: `carrier-lan/src/carrier.ts:7-8,189,281` — `NodeSocketServer.make` and `NodeSocket.makeNet` called inside the carrier, plus `:206` (`serviceOption(NodeSocket.NetSocket)` or `Effect.die`)
- Evidence: `fleet/src/coordinator.ts:1,246` (`nodeListen` default), `fleet/src/plugin.ts:6,689` (see PAL-1)
- Why it matters: these are not `node:*` imports, so lint passes, but the plugin cannot load on workerd or the browser, contrary to Golden rule 6.
- Fix: take a `SocketServer` / `Socket` factory service in `R` and provide the Node implementation from the entry (`federation/src/platform.ts` already does this correctly with `nodeFederationLayer`).
- Own: `carrier-lan/src/carrier.ts`, `fleet/src/coordinator.ts`, `fleet/src/plugin.ts`
- Failing-first: type-level: `carrier-lan/src/carrier.ts` has no `@effect/platform-node` import, and the existing `no-node-imports` test is extended to `@effect/platform-node` outside `*-main.ts`, `platform.ts` and `node.ts`.

##### PAL-11. `Effect.fn` and spans are rare (impact: low; category: Rule)

- Counts: 1410 `Effect.gen(function*` against 132 `Effect.fn(` and 135 `withSpan` in the slice. Plugins with zero `Effect.fn`: `backlog/src` (73 gen), `code-intel/src` (65); near zero: `agent-loop/src` (99 gen, 1 fn), `federation/src` (150 gen, 5 fn)
- Evidence: `code-intel/src/diagnostics.ts:192` (static `symbols` method returning `Effect.gen`), `backlog/src/service.ts` (whole service)
- Fix: convert named effectful functions to `Effect.fn('<subject> <verb>')(function* …)`, starting with LSP/IO work units (`code-intel`) and `backlog` sync. Do not add spans on hot pure paths.
- Own: `code-intel/src/diagnostics.ts`, `code-intel/src/refactor.ts`, `backlog/src/service.ts`, `backlog/src/sync.ts`
- Failing-first: a span test that reads `code.symbols` with a test tracer and asserts the span `code symbols` exists.

##### PAL-12. Small rule items (impact: low; category: Rule/TypeHole)

- `Data.TaggedError` where the rule asks for `Schema.TaggedError`: `carrier-iroh/src/errors.ts:7,10`, `federation/src/remote.ts:272` (`HostMoved`, internal only, acceptable)
- `activity/src/since.ts:15,17` — `parseSince` throws `Error` from an operation body (`activity/src/plugin.ts:139`). Make the input a Schema transform to milliseconds (a `Duration` codec) so there is no throw path.
- `federation/src/sharing.ts:187` (`safeRelative`) — hand validation of a peer-shipped path. Move it to a `Schema.check` on `ShippedFile.path` (`federation/src/sharing-contracts.ts:198`) so every consumer gets it.
- Own: `carrier-iroh/src/errors.ts`, `activity/src/since.ts`, `activity/src/contracts.ts`, `federation/src/sharing-contracts.ts`, `federation/src/sharing.ts`
- Failing-first: decode `{ path: '../x', text: '' }` with `ShippedFile` and assert it fails.

##### PAL-13. Local TS interfaces duplicate the `ui.contributions` PanelKind contract (impact: low; category: TypeHole)

- Evidence: `drop/src/ui-metadata.ts:10` (`DropsPanelKind`), `best-of/src/ui-metadata.ts:10`, `delegation/src/ui-metadata.ts:14`, `leftovers/src/ui-metadata.ts:11`, `inbox/src/ui-metadata.ts:6`. Each copies `packages/docklayout/src/contracts.ts:57` (`Schema.TaggedStruct('PanelKind', …)`) by hand to avoid a dependency cycle (comment at `drop/src/ui-metadata.ts:2-5`).
- Why it matters: a field renamed in the contract is not caught at compile time. The drift shows up only when the layout decodes the entry at page registration.
- Fix: move the `PanelKind`/`SettingsSection` Schemas into a leaf contracts module with no layout runtime (for example `@maocode/ui-contracts`, or a `kernel` subpath) and type each entry with `satisfies typeof PanelKind.Encoded`.
- Own: `packages/docklayout/src/contracts.ts`, the five `ui-metadata.ts` files above
- Failing-first: type-level: `dropsPanel satisfies typeof PanelKind.Encoded` compiles, and adding a required field to the Schema breaks the five plugins.

**Counts:** R 4 (PAL-1, 2, 3, 4); Layer 1 (PAL-1, ~15 sites); Error 4 (PAL-5, 6, 7, 8; about 170 swallow sites, 57 `orDie`/`die`, 10 `Effect.promise`); TypeHole 4 (PAL-3, 9, 12, 13; 7 real casts, 5 duplicate interfaces); Rule 3 (PAL-10, 11, 12).

**Clean:** `as unknown as` 0; `as any` and explicit `any` 0 (matches are comments only); `runPromise`/`runSync`/`runFork`/`ManagedRuntime` 0 in library code; `Layer.fresh` 0; `node:*` imports only in the allowlisted `codemode/src/sandbox-runner.ts`; `JSON.parse` only in the documented module-free child runners (`codemode` sandbox runner, `dsh-compat` runner, with lint disables); `Context.Tag`/`GenericTag` 0 (15 `Context.Service`); no `Record<string, unknown>` params; no stringly `invoke(operation: string, …)` seam in this slice, though there are 84 `kernel.invokeEncoded('<literal id>', …)` calls to ops from other plugins (by design for optional deps, outputs decoded); `federation/src/platform.ts` provides Node layers correctly at the entry.

### Appendix — plugins-m-z

#### Effect audit — plugins m–z (mcp … workspace-jj)

Baseline counts (non-test, non-bench `src`): `as unknown as` 0, `as any` 0, `: any` 0, `from "node:` 0, `JSON.parse` 0 (1 comment), `runPromise/runSync/runFork` 6 in src (rest in bench/scripts), `Effect.promise` 14, `Data.TaggedError` 9 (relay), `Effect<_, unknown>` 18 signatures, `orDie` 50, `Effect.die` 15, `catchCause` 64, `Effect.ignore` 66, string-literal `invokeEncoded('…')` ~70 (89 total).

##### PMZ-1. Child-run and config domain errors turned into defects (impact: high; category: Error)

- Evidence: plugins/runs/src/runs-plugin.ts:699-702 — `RunNotFound | RunStateConflict | StaleEpoch | InvokeError` of a child → `Effect.die(\`child run … could not be driven\`)`
- Evidence: plugins/workspace-jj/src/workspaces.ts:1344,1348 — `store.find(thread).pipe(Effect.orDie)` and `Effect.die(new WorkspaceRootMissing(...))` ("`workspace.root` has no error channel")
- Evidence: plugins/workspace-jj/src/workspaces.ts:793 — `Effect.die(new WorkspaceRevisionMissing(...))`, a `Schema.TaggedError` thrown as a defect; :605 `store.find(...).pipe(Effect.orDie)` inside `messages.send` around
- Evidence: plugins/tools-core/src/shared-server-environment.ts:41 — `Effect.die(new MissingDefaultEnvironment({hint}))` (a config/install problem with a recovery hint)
- Evidence: plugins/portals/src/plugin.ts:560,604; plugins/models/src/models-plugin.ts:252 — `kernel.invoke*(...).pipe(Effect.orDie)` (denied / not registered → defect)
- Why it matters: defects bypass typed handling, lose the `hint`, and count as plugin defects for hot-reload probation (AGENTS rule 6) — a missing config or a SQLite hiccup can auto-revert a healthy plugin version.
- Fix: give `workspace.root`/`shell.environment` operation contracts an error union (`WorkspaceRootMissing | WorkspaceStorageError`, `MissingDefaultEnvironment`); `Effect.fail` instead of `die`; in runs map child errors to the existing `EngineError` / a new `ChildRunFailed` TaggedError on the failure channel; replace `orDie` on kernel calls with `mapError` to the plugin's own TaggedError.
- Own: plugins/runs/src/runs-plugin.ts, plugins/workspace-jj/src/workspaces.ts, plugins/workspace-jj/src/contracts.ts, plugins/tools-core/src/shared-server-environment.ts, plugins/tools-core/src/contracts.ts, plugins/portals/src/plugin.ts, plugins/models/src/models-plugin.ts
- Failing-first: runs test: child kind whose run row is deleted mid-drive → parent `runs.drive` exit is `Fail(ChildRunFailed)` not `Die` (`Exit.isFailure && !Cause.hasDies`); workspace-jj test with a failing store layer → `workspace.root` fails with tagged error.

##### PMZ-2. Stringly cross-plugin calls with hand-copied output Schemas (impact: high; category: TypeHole)

- Evidence: plugins/pools/src/plugin.ts:89-97,328-329 — local `FleetRunOutput` struct duplicates fleet's contract; `invokeEncoded('fleet.run', …)` then `decodeUnknownEffect(FleetRunOutput).pipe(Effect.orDie)`
- Evidence: plugins/reviews/src/reviews-plugin.ts:63-64,147 — local `ThreadResolve = {value: Unknown, source: String}` for `invokeEncoded('config.resolve', …)`
- Evidence: plugins/starters/src/plugin.ts:16,25 — `decodeWhere(invokeEncoded('runtime.info', {}))`
- Evidence: plugins/self-improve/src/plugin.ts:487,643,764; plugins/members/src/plugin.ts:285,294,372,393,429; plugins/team/src/grants.ts:89,141,153 — same pattern (~70 sites, 30 files)
- Evidence: plugins/webmcp/src/bridge.ts:88-91 — `invoke(operation: string, input: Json) => Effect<unknown, unknown>`; `describeFailure` introspects `unknown`
- Why it matters: a renamed op id or reshaped output in the owning plugin compiles fine and fails at runtime (often as a defect via `orDie`, or silently via `Effect.option`).
- Fix: import the operation definition from the owner's `/contracts` subpath (already done for `modelsInvoke`, `triggersDisable`, `leftoversDisown`) and call `kernel.invoke(def, input)`; where a package dep would cycle, move the op definition into `@maocode/runtime-contracts`. Delete the local Schemas. For webmcp, type `KernelCall.invoke` error as the kernel's `InvokeError | WireError` union.
- Own: plugins/pools/src/plugin.ts, plugins/reviews/src/reviews-plugin.ts, plugins/starters/src/plugin.ts, plugins/self-improve/src/plugin.ts, plugins/members/src/plugin.ts, plugins/team/src/grants.ts, plugins/webmcp/src/bridge.ts (first batch; rest mechanical)
- Failing-first: type-level: delete the local `FleetRunOutput`, reference `fleetRun.output` — a field rename in fleet contracts must break `tsrs` on pools; add a lint (ast-grep) `invokeEncoded\('[a-z]` with a ratchet cap.

##### PMZ-3. catchCause that silently drops failures _and defects_ (impact: medium; category: Error)

- Evidence: plugins/reviews/src/reviews-plugin.ts:152 — `configThreadMode` `.pipe(Effect.catchCause(() => Effect.succeedNone))`: any config/DB failure or bug → thread mode "unset" → wrong review gating, no log
- Evidence: plugins/reviews/src/reviews-plugin.ts:280 — `readWorkspaceFile` `catchCause(() => succeed(undefined))` (also eats interrupts/defects)
- Evidence: plugins/portals/src/publish.ts:106 — `handle.exitCode … catchCause(() => succeed({_tag:'exit'}))`
- Evidence: plugins/relay/src/relay-app.ts:17 — peer writer loop `catchCause(() => Effect.void)`
- Evidence: plugins/portals/src/mux.ts:290,299,535 — Reset writes `catchCause(() => Effect.void)`
- Why it matters: defects (bugs) and interruptions are converted into "normal" values; reviews may run with the default mode while the user set a thread mode.
- Fix: use `Effect.catch` (typed failures only) + `Effect.logWarning` with the cause; never catchCause without `Cause.hasDies → failCause` guard (mux.ts:285 already shows the right shape).
- Own: plugins/reviews/src/reviews-plugin.ts, plugins/portals/src/publish.ts, plugins/relay/src/relay-app.ts, plugins/portals/src/mux.ts
- Failing-first: reviews test: provide a `config.resolve` impl that dies → `reviews` hook should fail/die, currently resolves to default mode.

##### PMZ-4. Effect.ignore on state-changing writes, rollbacks and IPC handling (impact: medium; category: Error)

- Evidence: plugins/processes/src/supervisor/daemon.ts:241,254,258,297 — `registry.markFinished/markRestarting(...).pipe(Effect.ignore)`: a failed SQLite write leaves a process "running" forever
- Evidence: plugins/processes/src/supervisor/daemon.ts:425-435 — whole request handler `.pipe(Effect.ignore)`; malformed request (`decodeInput … Effect.option`) or failed `writeAtomic` → client waits until its deadline with no trace
- Evidence: plugins/plugin-manager/src/pack-engine.ts:1327 — `Effect.ignore(revertAll(applied, …))`; plugins/plugin-manager/src/manager.ts:559 — `Effect.ignore(Store.restore(...))`: a failed rollback is invisible
- Evidence: plugins/workflows/src/plugin.ts:138, plugins/pr-steward/src/plugin.ts:120 — `Effect.ignore(kernel.invoke(triggersDisable/Enable,…))`
- Why it matters: make-before-break rollback failure and lost lifecycle transitions are exactly the states a user must see (golden rule 11: name the next step).
- Fix: `Effect.tapError(Effect.logWarning(...))` + `Effect.ignore` at minimum (or `Effect.ignoreLogged`); for rollbacks, surface as `cause` on the outer TaggedError; daemon: write an error response for undecodable requests.
- Own: plugins/processes/src/supervisor/daemon.ts, plugins/plugin-manager/src/pack-engine.ts, plugins/plugin-manager/src/manager.ts, plugins/workflows/src/plugin.ts, plugins/pr-steward/src/plugin.ts
- Failing-first: processes test: drop a malformed `.req` file in the control dir → client gets `{ok:false}` response quickly (today: timeout).

##### PMZ-5. Process-global singleton built with runSync outside the ConfigProvider (impact: medium; category: R)

- Evidence: plugins/team/src/feed.ts:27-31 — `let peerRedactor`; `peerRedactor ??= Effect.runSync(makeRedactor(undefined))`
- Evidence: plugins/federation/src/redaction.ts (makeRedactor) reads `Config.String('HOME')` — so feed.ts uses the default env provider, not the runtime's, and caches it for the process
- Why it matters: two kernels in one process (tests, multi-home server) share the first HOME's redaction rules; a test ConfigProvider is ignored; hides an R dependency (`ConfigProvider`).
- Fix: build the redactor in team plugin `setup` (`yield* makeRedactor(settings)`) and pass it into `Feed.rows` (or make it a `Context.Reference`); delete the module `let` and the oxlint disable.
- Own: plugins/team/src/feed.ts, plugins/team/src/plugin.ts
- Failing-first: team test with `ConfigProvider.fromUnknown({HOME:'/tmp/x'})` and a title containing `/tmp/x/…` → expects `~/…`; fails today if HOME differs.

##### PMZ-6. Module-level mutable caches/counters outside Effect (impact: low; category: R)

- Evidence: plugins/web-app/src/assets-source.ts:81-86 — `let cached` + `Effect.suspend`; concurrent first requests both load; cache keyed on nothing (first FileSystem wins for the process)
- Evidence: plugins/webmcp/src/bridge.ts:93-94 — `let calls` correlation counter shared by every bridge
- Evidence: TUI views: plugins/references/src/tui/references.ts:36, plugins/threads/src/tui/holds.ts:34, plugins/observability/src/tui/traces.ts:66, plugins/observability/src/tui/decisions.ts:43 — module `let` view state (breaks rule "two panels keep their own state" if a TUI shows two)
- Fix: `Effect.cached(load)` created in web-app plugin setup; counter in a `Ref` per bridge; TUI state into the view's state/model.
- Own: plugins/web-app/src/assets-source.ts, plugins/web-app/src/plugin.ts, plugins/webmcp/src/bridge.ts, the 4 TUI files
- Failing-first: web-app test: two concurrent `loadWebAssets` with a counting FileSystem layer → readDirectory called once.

##### PMZ-7. Effect.promise around a rejecting stream; `unknown` error channel (impact: medium; category: Error)

- Evidence: plugins/web-app/src/route.ts:123-126 — `gunzip` via `Effect.promise(… DecompressionStream('gzip'))`: corrupt asset rejects → defect, not the existing `WebAssetsFailure` (assets-source.ts:22) with its rebuild hint
- Evidence: plugins/web-app/src/assets-source.ts:36-39 (gzip) same; :54,:60,:84 and route.ts:366 typed `Effect<_, unknown, …>` though errors are `PlatformError | WebAssetsFailure`
- Fix: `Effect.tryPromise({ try, catch: e => corruptAsset(String(e)) })`; narrow signatures to `PlatformError | WebAssetsFailure`.
- Own: plugins/web-app/src/route.ts, plugins/web-app/src/assets-source.ts
- Failing-first: route test serving an asset map with non-gzip bytes to a client without `accept-encoding: gzip` → expect 500 with hint body, currently a defect.

##### PMZ-8. `Effect<_, unknown>` callback/option types erase errors (impact: low; category: TypeHole)

- Evidence: plugins/runs/src/run-scope.ts:45,83,113,119 — compensation/replayCheck `Effect<_, unknown, RC>`; plugins/runs/src/runs-plugin.ts:200
- Evidence: plugins/runs/src/run-kind.ts:68; plugins/plans/src/step-runner.ts:337; plugins/triggers/src/pipeline.ts:180
- Evidence: plugins/self-improve/src/signal-advice.ts:25, plugins/watchtower/src/extract.ts:217 (Judge), plugins/self-improve/src/store.ts:119, plugins/processes/src/supervisor/session.ts:36
- Why it matters: callers can only `describe(error)` stringly; errors lose tags across the journal.
- Fix: parameterize `E` (`compensate: (…) => Effect<unknown, E, RC>`) or constrain `E extends { _tag: string }` and journal the tag.
- Own: plugins/runs/src/run-scope.ts, plugins/runs/src/run-kind.ts, plugins/runs/src/runs-plugin.ts, plugins/plans/src/step-runner.ts, plugins/triggers/src/pipeline.ts, plugins/self-improve/src/signal-advice.ts, plugins/watchtower/src/extract.ts
- Failing-first: type-level: `RunActivity` with `compensate` returning `Effect<_, string>` should be rejected once `E extends {_tag}`.

##### PMZ-9. Crypto provided deep inside plugins, layer copies duplicated (impact: low; category: Layer/R)

- Evidence: plugins/pools/src/plugin.ts:78,349-351 — local `cryptoLayer`, provided 3× in a row (three builds) to pull `KeyIdentities`/`SecureRandom` out
- Evidence: plugins/task-collab/src/plugin.ts:40,90-91 — byte-identical `cryptoLayer` copy
- Evidence: plugins/relay/src/plugin.ts:144-145,211,428,433; plugins/relay/src/client.ts:397; plugins/portals/src/attach.ts:163 — `Effect.provide(relayCryptoLayer)` per call
- Evidence: plugins/members/src/plugin.ts:99, plugins/team/src/plugin.ts:78 — duplicate `hashCode` via `Effect.promise(crypto.subtle.digest)` bypassing `Digest`
- Why it matters: crypto is a platform service (AGENTS: provide once at entry); per-call provide rebuilds layers and stops a host from swapping the crypto backend (workerd/test).
- Fix: one `federationCryptoLayer` exported from `@maocode/federation`; plugins `yield* KeyIdentities`/`Digest` from R, provided once by the runtime; members/team use `Digest.digest(sha256)`.
- Own: plugins/pools/src/plugin.ts, plugins/task-collab/src/plugin.ts, plugins/relay/src/plugin.ts, plugins/relay/src/channel.ts, plugins/members/src/plugin.ts, plugins/team/src/plugin.ts
- Failing-first: type-level: remove `Effect.provide(cryptoLayer)` in pools setup → setup R must list `KeyIdentities | SecureRandom` and the runtime test layer must satisfy it.

##### PMZ-10. Local ui-metadata interfaces duplicate `UiContribution` (impact: low; category: TypeHole)

- Evidence: plugins/pools/src/ui-metadata.ts:10, plugins/prompt-stash/src/ui-metadata.ts:10, plugins/workspace-jj/src/ui-metadata.ts:14 — hand-written `PanelKind` interfaces (10 other plugins use `UiContribution` from `@maocode/docklayout/contracts`)
- Why it matters: contract drift (new required field, renamed tag) is not caught for these three panels.
- Fix: move the `UiContribution` Schema to a cycle-free package (`@maocode/runtime-contracts/ui`) and `satisfies UiContribution` everywhere.
- Own: the 3 ui-metadata files, packages/runtime-contracts (new `ui.ts`), plugins/docklayout/src/contracts.ts
- Failing-first: type-level: `satisfies UiContribution` on `poolsPanel`.

##### PMZ-11. Effect.fn barely used; domain errors as Data.TaggedError (impact: low; category: Rule)

- Evidence: 38 `Effect.fn(` vs ~1630 `Effect.gen(function*` in m–z src; top: plugins/runs/src/runs-plugin.ts (53 gen), plugins/team/src/plugin.ts (49), plugins/workspace-jj/src/workspaces.ts (38), plugins/plugin-manager/src/pack-engine.ts (36), plugins/members/src/plugin.ts (35); 166 `withSpan`
- Evidence: plugins/relay/src/carrier.ts:31,34,37,67,74; plugins/relay/src/config.ts:76,82; plugins/relay/src/host.ts:81,192 — `Data.TaggedError` (not serializable across the wire, unlike `Schema.TaggedError`)
- Fix: codemod `const f = (args) => Effect.gen(function* …)` → `Effect.fn('<subject> <verb>')(function* (args) …)` for exported/store functions first; relay errors → `Schema.TaggedError` with `message`/`hint`.
- Own: plugins/relay/src/carrier.ts, plugins/relay/src/config.ts, plugins/relay/src/host.ts (+ codemod per plugin)
- Failing-first: lint ratchet: add an ast-grep rule `exported arrow returning Effect.gen` with current cap, lower per batch.

Counts: Error 5 (PMZ-1,3,4,7 + part of 8), TypeHole 3 (PMZ-2,8,10), R 3 (PMZ-5,6, part 9), Layer 1 (PMZ-9), Rule 1 (PMZ-11). High 2, medium 5, low 4.

Clean: no `as any`/`as unknown as`/explicit `any`; the 4 real `as` casts (portals/src/wire.ts:34, plugin-manager/src/pack-engine.ts:1252, members/src/share-until.ts:217, webmcp/src/devtools.ts:188) carry SAFETY notes and are sound; no `node:*` imports; no `JSON.parse`; no `ManagedRuntime`, `Layer.fresh`, `Context.Tag`/`Effect.Service` (only `Context.Reference` + `Context.Service`); `runPromise/runFork` in src only at documented callback boundaries (webmcp bridge/devtools WebMCP+Playwright adapters, relay `RelayWebSocket` constructor adapter) — rest in bench/scripts entry points; `Effect.provide(NodeServices.layer|FetchHttpClient.layer)` only in scripts/CLI entries; `Effect.promise(() => import(...))` lazy-loads of bundled modules (acceptable); store constructors `makeStore(sql)` capture services once in setup (fine); `Effect.die(string)` in runs replay/run-kind/threads store are true invariants; `throw new Error` (~55) confined to TUI key handlers (TUI action contract) and webmcp driver/web-tools DNS callback adapters. Not checked: test-layer vs production divergence (time-boxed).

### Appendix — cli-tui

#### Effect audit — cli-tui (apps/cli, apps/tui, apps/setup)

##### cli-tui-1. Platform layers provided deep inside library functions (hidden R, shadow entry layers) (impact: high; category: R)

- Evidence: `FetchHttpClient.layer` ×6 — apps/cli/src/served.ts:98, apps/cli/src/remote.ts:270, apps/cli/src/release-key.ts:118, apps/cli/src/lkg/swap.ts:378, apps/cli/src/shared-server/attach.ts:82 (+ commands/serve-install.ts:398)
- Evidence: `Digest.layerWebCrypto` ×5 — apps/cli/src/disk-config.ts:16, apps/cli/src/shared-server/build-id.ts:40, apps/cli/src/lkg/swap.ts:153, apps/cli/src/commands/lkg.ts:211, apps/tui/src/app/first-frame.ts:41
- Evidence: `Socket.layerWebSocketConstructorGlobal` ×4 — apps/cli/src/remote.ts:333, apps/cli/src/commands/chat.ts:183, apps/cli/src/shared-server/thin-repl-attach.ts:168, apps/cli/src/shared-server/detach.ts:192
- Evidence: `NodeServices.layer` in library code — apps/tui/src/editor.ts:76 (static import L1, plus `process.stdin` globals L73-80)
- Why it matters: functions advertise R=never while hard-wiring fetch/WebCrypto/Node; a test or workerd/browser entry cannot substitute HttpClient/Digest (inner provide wins), violating "provide platform layers once at the entry point".
- Fix: add `FetchHttpClient.layer`, `Digest.layerWebCrypto`, `Socket.layerWebSocketConstructorGlobal` to the entry `platform` (apps/cli/src/start.ts:141) and apps/tui/src/main.ts:118; delete the inner `Effect.provide`s so HttpClient/Digest/WebSocketConstructor show in R; editor.ts takes ChildProcessSpawner from R and a Terminal/Stdio raw-mode service instead of `process.stdin`.
- Own: apps/cli/src/start.ts, served.ts, remote.ts, release-key.ts, lkg/swap.ts, shared-server/attach.ts, disk-config.ts, apps/tui/src/main.ts (split: digest/socket/editor in a 2nd batch)
- Failing-first: `served.liveOrigin` with a test `HttpClient` layer answering 200 for `/health` → expect `Some(url)`; today the inner FetchHttpClient shadows it and hits the real network (None).

##### cli-tui-2. TUI remote/local connect rejections become defects in a never-failing lazy connection (impact: high; category: Error)

- Evidence: apps/tui/src/main.ts:34-38 — `Effect.promise(() => import(...).then(sdk => sdk.connect(url, …)))`
- Evidence: apps/tui/src/main.ts:44 — `Effect.promise(() => … sdk.localConnection(…))`
- Evidence: apps/tui/src/lazy-connection.ts:8 — `load: Effect.Effect<Connection>` (E=never)
- Contrast: apps/cli/src/shared-server/thin-tui.ts:91-98 does the same connect with `tryPromise` → `server_unreachable` + hint.
- Why it matters: bad token / unreachable `--url` / boot failure in standalone `mao-tui` is a defect (stack, no recovery hint), breaking golden rule 11.
- Fix: `Effect.tryPromise` → `Schema.TaggedError` `TuiConnectFailed { message, hint }`; type `lazyConnection.load` as `Effect<Connection, TuiConnectFailed>` and map it into the Connection error channel (wire error with hint).
- Own: apps/tui/src/main.ts, apps/tui/src/lazy-connection.ts
- Failing-first: `lazyConnection({ load: <failing connect> }).invokeEncoded('x', {})` → expect a typed failure with hint; today `Exit` is a Die.

##### cli-tui-3. Turn event followers swallow every Cause, truncating output with exit 0 (impact: high; category: Error)

- Evidence: apps/cli/src/turn.ts:280 — agent-events follower `Effect.catchCause(() => Effect.void)`
- Evidence: apps/cli/src/turn.ts:318 — journal follower, same
- Evidence: apps/cli/src/turn.ts:401 — follow-run follower, same
- Evidence: apps/cli/src/turn.ts:336, :415 — then waits `turnFinished`/`flushed` with `timeoutOption('5 seconds')` and continues
- Why it matters: a transport/decode failure or defect mid-turn silently drops the rest of the transcript, stalls 5 s, and reports success; defects hidden.
- Fix: replace with `Effect.catchCause(cause => Cause.hasInterruptsOnly(cause) ? Effect.void : <record cause>)` and fail the turn (CliFailure with hint "follow it with mao threads tail <id>") when a follower died before `turn_finish`.
- Own: apps/cli/src/turn.ts
- Failing-first: drive `turn` with a `calls.stream` that fails after one event → expect a CliFailure; today success with partial output.

##### cli-tui-4. Best-effort probes use catchCause (defects & interrupts swallowed) (impact: medium; category: Error)

- Evidence: apps/cli/src/served.ts:77, :89, :117, :147, :274 — `catchCause(() => Effect.void | succeed(None|[]))`
- Evidence: apps/cli/src/shared-server/projects.ts:71 — `catchCause(() => Effect.succeed(\`${file}:-\`))`
- Evidence: apps/tui/src/pairing.ts:119 — `catchCause(() => Effect.void)`
- Evidence: apps/cli/src/shared-server/thin-tui.ts:220 — `Deferred.await(booted).pipe(Effect.catchCause(() => Effect.never))` (boot failure ⇒ every screen call hangs; only the outer race at :230 saves it)
- Why it matters: a bug (defect) in record parsing/host probing reads as "no server", and interruption is turned into success.
- Fix: `Effect.catch`/`orElseSucceed` (failures only) for the expected-absence cases; keep defects; thin-tui: fail the lazy load with the boot CliFailure instead of `never`.
- Own: apps/cli/src/served.ts, apps/cli/src/shared-server/projects.ts, apps/cli/src/shared-server/thin-tui.ts, apps/tui/src/pairing.ts
- Failing-first: `served.liveOrigin` where `Host.isAlive` dies → expect Die exit; today `None`.

##### cli-tui-5. Effect.promise around rejecting promises (and Effect.ignore that cannot ignore them) (impact: medium; category: Error)

- Evidence: apps/setup/src/build.ts:60 — `Effect.promise(() => build(...))` (Vite build rejects on any error)
- Evidence: apps/cli/src/shared-server/thin-tui.ts:99 — `Effect.promise(() => client.close()).pipe(Effect.ignore)`: rejection is a defect, `ignore` is a no-op
- Evidence: apps/tui/src/hot/vite-source.ts:71 — finalizer `Effect.promise(() => server.close())`
- Evidence: apps/cli/src/asset-files.ts:31 — CompressionStream via `Effect.promise`
- Why it matters: build failures surface as defects without the `{message, hint}` the file's own `CatalogRequired` follows; close errors kill finalizers.
- Fix: `Effect.tryPromise` with `SetupBuildFailed` TaggedError (build.ts) / `Effect.tryPromise(...).pipe(Effect.ignore)` for closes.
- Own: apps/setup/src/build.ts, apps/cli/src/shared-server/thin-tui.ts, apps/tui/src/hot/vite-source.ts, apps/cli/src/asset-files.ts
- Failing-first: `buildSetupApp` with a broken vite root → expect Fail(SetupBuildFailed); today Die.

##### cli-tui-6. Raw-mode Terminal layer duplicated 5× and re-provided inside commands (impact: medium; category: Layer)

- Evidence: apps/tui/src/main.ts:114, apps/cli/src/cli.ts:620, apps/cli/src/shared-server/thin-tui.ts:33, apps/cli/src/commands/replay.ts:24, apps/cli/src/commands/tui.ts:26 — identical `Layer.effect(Terminal.Terminal, NodeTerminal.make(() => false))`
- Evidence: provided deep at cli.ts:628/:670, commands/tui.ts:164/:171, thin-tui.ts:165/:228, replay.ts:96/:151, overriding the entry `terminal` (apps/cli/src/start.ts:116)
- Why it matters: commands statically import NodeTerminal and shadow whatever Terminal the entry/tests provide; 5 copies drift.
- Fix: one `rawTerminal` layer (apps/tui/src/terminal-layer.ts, `NodeTerminal.make(() => false)`) provided once at start.ts/tui main.ts; commands require `Terminal` in R.
- Own: apps/cli/src/start.ts, apps/cli/src/cli.ts, apps/cli/src/commands/tui.ts, apps/cli/src/commands/replay.ts, apps/cli/src/shared-server/thin-tui.ts, apps/tui/src/main.ts
- Failing-first: run the `replay` command handler with a test Terminal layer at the edge and assert frames hit it; today the inner NodeTerminal wins.

##### cli-tui-7. Stringly `invokeEncoded` for built-in ops + local Schemas duplicating contracts (impact: medium; category: TypeHole)

- Evidence: apps/cli/src/commands/tools.ts:17,21 — local `ToolCatalog` + `invokeEncoded('tools.list', …)` while apps/cli/src/exposed/manifest.ts:216 already uses typed `kernel.invoke(toolsList, {})`
- Evidence: apps/cli/src/repl-loop.ts:159,906 — local `RuntimeStatus` + `'runtime.info'` (contract: packages/runtime/src/runtime-plugin.ts:35)
- Evidence: apps/cli/src/commands/setup-web.ts:145 — `call = (operation: string, input: Schema.Json)`, used :148-232; local `DetectionAnswer`/`AccountsAnswer` :88,:96 (contract: plugins/ai-accounts/src/contracts.ts:400; plugins/config/src/contracts.ts:344)
- Evidence: apps/cli/src/exposed/manifest.ts:123,141 — local `PluginKinds` + `'plugins.list'` (plugins/plugin-manager/src/contracts.ts:250); apps/cli/src/commands/repl.ts:120 `'triggers.run'`
- Why it matters: contract drift becomes a runtime "shape this command does not know" instead of a compile error.
- Fix: `kernel.invoke(<contract>, input)` with lazily imported `/contracts` subpaths (as manifest.ts:212 does); delete the local schemas.
- Own: apps/cli/src/commands/tools.ts, apps/cli/src/repl-loop.ts, apps/cli/src/commands/setup-web.ts, apps/cli/src/exposed/manifest.ts, apps/cli/src/commands/repl.ts
- Failing-first: type-level: rename `runtime.info` output field `approvals` → CLI must fail typecheck; today it compiles.

##### cli-tui-8. Domain errors raised as defects; TuiUiControlError extends Error (impact: medium; category: Error)

- Evidence: apps/tui/src/replay/viewer.ts:82 — empty archive → `Effect.die(new ReplayDefect)` although `ReplayMalformed` is in `TuiReplayFailure` (:74)
- Evidence: apps/tui/src/replay/recorder.ts:162 — "never settled … stop the session, then export it again" (a user hint) as `Effect.die`
- Evidence: apps/tui/src/app/ui-control.ts:123 — `class TuiUiControlError extends Error`; thrown :199, died :458, :523
- Why it matters: user-recoverable states lose typed handling and hint rendering; rule "Schema.TaggedError for domain errors".
- Fix: viewer → `ReplayMalformed`; recorder → new `ReplayUnsettled` TaggedError in replay/divergence.ts; TuiUiControlError → `Schema.TaggedError` (keep die for true invariants at :458).
- Own: apps/tui/src/replay/viewer.ts, apps/tui/src/replay/recorder.ts, apps/tui/src/replay/divergence.ts, apps/tui/src/app/ui-control.ts
- Failing-first: `openTuiReplay` on a zero-frame archive → expect `Fail(ReplayMalformed)`; today Die.

##### cli-tui-9. Setup page: untyped bridge errors, cast on Cause.squash, fetch as plain arg (impact: medium; category: TypeHole)

- Evidence: apps/setup/src/main.ts:52 — `Cause.squash(exit.cause) as { message; hint }` (a defect squashes to an Error ⇒ `hint` undefined)
- Evidence: apps/setup/src/bridge-client.ts:22,27,33 — plain-object `SetupFailure` errors, no tag
- Evidence: apps/setup/src/bridge-client.ts:54,75,97,151 — `const answer: JsonValue = yield* attempt(() => response.json())` (Promise<any> → JsonValue, unchecked)
- Evidence: apps/setup/src/bridge-client.ts:39,49,67 — `fetch: typeof globalThis.fetch` threaded as an argument instead of `HttpClient`
- Why it matters: a defect renders "undefined" hint; no tag to branch on; transport not substitutable.
- Fix: `SetupBridgeFailure` Schema.TaggedError in @maocode/discover-ui/adapters; main.ts uses `Cause.findErrorOption` + defect fallback `{message, hint:'Reload…'}`; client requires `HttpClient` (FetchHttpClient.layer at main.ts entry) and `HttpClientResponse.schemaBodyJson`.
- Own: apps/setup/src/bridge-client.ts, apps/setup/src/main.ts, packages/discover-ui/src/adapters (SetupFailure def)
- Failing-first: `run(Effect.die(new Error('x')))` → expect `failure.hint` defined; today undefined.

##### cli-tui-10. Server-address probe captures its own NodeServices to keep R=never (impact: low; category: R)

- Evidence: apps/cli/src/remote.ts:109-113 — `recordedOrigin` imports NodeServices and `orElseSucceed(None)`; comment says `ServerShape.invoke` (packages/cli-plugin/src/server.ts:23) must require nothing
- Why it matters: hidden FS dependency, Node-only, failures read as "no server".
- Fix: build ServerShape inside contributed-runtime with the booted context (apps/cli/src/contributed-runtime.ts:68 already has it) and `Effect.provideContext` once there; drop the dynamic NodeServices.
- Own: apps/cli/src/remote.ts, apps/cli/src/contributed-runtime.ts
- Failing-first: type-level: `recordedOrigin` R includes FileSystem|Path after removing the inner provide.

##### cli-tui-11. Setup page state in module-level mutable globals with async/await driver (impact: low; category: R)

- Evidence: apps/setup/src/main.ts:17-19,29 — `let csrfToken`, `let state`, `let data`, `let reviewTicket`; main.ts:48 `async run` per call
- Why it matters: lifecycle (review ticket race) hand-rolled; AGENTS rules 8/9 want XState/Effect UI.
- Fix: move to a SetupFlow XState actor (or Effect UI root) owning state + ticket; one runtime at the page entry.
- Own: apps/setup/src/main.ts, apps/setup/src/wizard.ts
- Failing-first: actor test: answer for ticket n arriving after Toggle is dropped.

##### cli-tui-12. Effect.fn/spans almost absent (impact: low; category: Rule)

- Evidence: 371 arrow `=> Effect.gen(` vs 18 `Effect.fn(` and 8 `withSpan` in the slice; hottest: apps/cli/src/shared-server/projects.ts (20), shared-server/commands.ts (20), shared-server/attach.ts (14), cli.ts (13), repl-loop.ts (12)
- Evidence: span-less fetch/spawn units: apps/cli/src/served.ts:92 `answers`, apps/cli/src/release-key.ts:118, apps/cli/src/lkg/swap.ts:378, shared-server/attach.ts daemon start
- Why it matters: rule "one span per fetch/spawn unit"; traces-first cannot name owners.
- Fix: mechanical `Effect.fn('<subject> <verb>')` on exported effectful functions, starting with fetch/spawn units.
- Own: apps/cli/src/served.ts, release-key.ts, lkg/swap.ts, shared-server/attach.ts
- Failing-first: trace test: `served.liveOrigin` records span `served probe`.

##### cli-tui-13. Two `as` casts (impact: low; category: TypeHole)

- Evidence: apps/cli/src/contributed-runtime.ts:42 — `plugins as ReadonlyArray<Plugin<RuntimeServices>>` (Plugin<never> widened)
- Evidence: apps/tui/src/app/ui-control.ts:198 — `specs[action.name as keyof typeof specs]`
- Fix: make `Plugin` covariant in R (or a `widenPlugin` constructor in cli-plugin); use `new Map(Object.entries(specs)).get(action.name)`.
- Own: apps/cli/src/contributed-runtime.ts, packages/cli-plugin/src (Plugin type), apps/tui/src/app/ui-control.ts
- Failing-first: type-level: cast removal compiles.

Counts: R 3 (1,10,11) · Layer 1 (6) · Error 5 (2,3,4,5,8) · TypeHole 3 (7,9,13) · Rule 1 (12) — 13 findings.

Clean: no `node:*` imports in slice source; no `as any` / `as unknown as` / explicit `any`; no raw `JSON.parse` in src (format.ts decodes through Schema; bench uses decodeUnknownSync); run* only at entries (apps/cli/src/start.ts:144, lkg/boot-failure.ts:8 process-level handler, apps/setup/src/main.ts:49 page entry, apps/tui/scripts); lazy-connection.ts:9 `runSync(Effect.cached)` is pure construction; no ManagedRuntime, no `Layer.fresh`; per-project runtime layers built once per project under a scope with close-on-error (shared-server/projects.ts:301-309); Schema.TaggedError used for most CLI errors (12 classes); test layers: only `FileSystem.layerNoop` in apps/cli/test/notice-concurrent-raise.test.ts:37 (narrow, intended).

### Appendix — web

#### Effect audit — web (apps/web, packages/web-plugin, packages/docklayout)

##### web-1. Global `pageClient` Deferred bypasses the `KernelClient` requirement (impact: high; category: R)

- Evidence: apps/web/src/web/kernel-client.ts:13 — `export const pageClient = Deferred.makeUnsafe<TransportClient>()`, filled as a side effect of the layer (:23)
- Evidence: apps/web/src/web/views/mention-composer.ts:317-318 — `Deferred.await(pageClient)` then `Effect.provideService(KernelClient, client)` deep inside a view
- Evidence: apps/web/src/web/views/composer-presence.ts:82, apps/web/src/web/views/starter-tasks.ts:65, apps/web/src/web/entry.ts:75 — same global await
- Why it matters: these streams show `R = never` but hang forever with no client (tests, replay page, a second connection); the real dependency is invisible to the type checker and to test layers.
- Fix: delete `pageClient`; make `compose`/`bindWhenShared`/starter-task streams require `KernelClient` (`yield* KernelClient`) and let the Mount/Subscription that runs them inherit it from the shell root context (already provided in entry.ts:170-173). `adoptViewer` reads `KernelClient` inside the same scoped program in `mountShell`.
- Own: apps/web/src/web/kernel-client.ts, apps/web/src/web/views/mention-composer.ts, apps/web/src/web/views/composer-presence.ts, apps/web/src/web/views/starter-tasks.ts, apps/web/src/web/entry.ts, apps/web/src/web/views/composer-component.ts
- Failing-first: type-level: after deleting the export, `composer-component.ts` must fail to compile until `KernelClient` appears in the stream's R; runtime: mount the composer in a scene with `replayKernel` and assert a mention lookup answers (today it waits on the never-resolved global).

##### web-2. Docklayout `Invoke` and plugin UI API erase the error channel to `unknown` (impact: high; category: Error)

- Evidence: packages/docklayout/src/store.ts:27 — `Invoke = <I,O,E>(op: OperationDef<I,O,E,…>, input: I) => Effect.Effect<O, unknown>` (transport keeps `E | ClientError`, packages/transport/src/client.ts:71)
- Evidence: packages/docklayout/src/store.ts:12-21 — `LayoutStoreShape` / `PresetStore` fail with `string` although `LayoutStorageFailure` / `LayoutPresetMissing` exist (packages/docklayout/src/contracts.ts:120,125)
- Evidence: packages/docklayout/src/ui/sources.ts:31,49 — `invoke: (operation: string, input: Schema.Json) => Effect.Effect<Schema.Json, unknown>`
- Evidence: packages/web-plugin/src/errors.ts:16-29,53 — `explainError(error: unknown)` re-discovers tags by string (`'TransportError'`, `'OperationDenied'`…) because the type was erased upstream
- Why it matters: callers cannot `catchTag`; remedies keyed by string tags drift silently when a tag is renamed; store failures are pre-rendered prose, not data.
- Fix: `Invoke` → `Effect.Effect<O, E | ClientError>` (import `ClientError` from `@maocode/transport/client`); store/preset methods fail with `LayoutStorageFailure | LayoutPresetMissing` and the UI maps to text in `ui/update.ts`; plugin `invoke` fails with `WireError | ClientError`; `remedies` keyed by `ClientError['_tag'] | WireError tags` union (typed `Record<Tag, string>`).
- Own: packages/docklayout/src/store.ts, packages/docklayout/src/preset-calls.ts, packages/docklayout/src/browser-store.ts, packages/docklayout/src/ui/update.ts, packages/docklayout/src/ui/sources.ts, packages/web-plugin/src/errors.ts
- Failing-first: type-level: `kernelStore(...).load.pipe(Effect.catchTag('LayoutStorageFailure', …))` compiles only after the fix; runtime: a store test asserting `Exit` failure `_tag === 'LayoutStorageFailure'`.

##### web-3. Module/Frame plugin API is a stringly invoke with a Json stand-in contract (impact: high; category: TypeHole)

- Evidence: packages/docklayout/src/ui/sources.ts:57-60 — `defineOperation({ id: operation, kind: 'query', input: Schema.Json, output: Schema.Json })` built per call from a caller string (also mislabels mutations as `query`)
- Evidence: packages/docklayout/src/ui/sources.ts:124-137 — `import(data:…)` module validated by duck typing; `isIslandModule` (:78-84) asserts `IslandModule<unknown, IslandParams>` from `typeof component === 'function'`
- Evidence: packages/docklayout/src/ui/sources.ts:135,137,339,344,352 — plain `new Error`/`Promise.reject(new Error(...))` beside the existing tagged `UiModuleUnavailable`
- Evidence: packages/docklayout/src/ui/sources.ts:210 — `FrameReply` is a hand TS union; `FrameRequest` (:151) is a Schema — protocol half-typed
- Why it matters: in-process path skips exposure/kind checks (`query` for a write), module bodies are trusted after a structural sniff, and frame messages can drift from the frame-side SDK.
- Fix: require `invokeById` (transport `invokeById`, which the server checks) and delete the stand-in `defineOperation` branch; define `FrameReply` as `Schema.Union` next to `FrameRequest` and `Schema.encode` before `postMessage`; replace plain `Error`s with `UiModuleUnavailable` (message+hint).
- Own: packages/docklayout/src/ui/sources.ts, packages/docklayout/src/contracts.ts, apps/web/src/web/shell/plugin-contributions.ts
- Failing-first: test: a Module body calling a mutation op through `api.invoke` on an in-process kernel must be refused as unexposed/mismatched kind (today it runs as `query`); type-level: `reply({ type: 'mao.result', id, ok: true })` without `output` rejected by the Schema type.

##### web-4. Module-level mutable singletons hold page services/state (impact: medium; category: R)

- Evidence: apps/web/src/web/effect-ui/shell-channel.ts:46 — `export const shellChannel = makeShellChannel()`; read directly at apps/web/src/web/views/thread-list-component.ts:911-912,955 (doc at :17 says "one per test", but the island reads the global)
- Evidence: apps/web/src/web/shell/page-registry.ts:9-10 — `pageRegistry` global, imported by apps/web/src/web/effect-ui/slot-items.ts:6 and apps/web/src/web/shell-actions.ts:7
- Evidence: apps/web/src/web/ui/toast.ts:8 — global `listeners` set; apps/web/src/web/install.ts:14 — `let deferred`
- Evidence: apps/web/src/web/effect-ui/slot-items.ts:19 and apps/web/src/web/shell/children.ts:33 — unbounded module `Map` caches of children keyed by `JSON.stringify(params)` (never evicted)
- Evidence: apps/web/src/web/shell/thread/thread-view-part.ts:815 — one `lastRows` memo shared by every thread panel (two panels thrash it; AGENTS rule "repeated panels keep their own state")
- Why it matters: tests and multiple roots share state; caches leak per params; dependencies are not in R so cannot be swapped.
- Fix: `ShellChannel`, `PageRegistry`, `Toasts` as `Context.Service` with `Layer.sync` provided once in `mountShell` (entry.ts:170); child caches move into the registry service (cleared on unregister); `lastRows` memo moves into the per-panel `ThreadViewModel` path or a `WeakMap` keyed by `model.messages`.
- Own: apps/web/src/web/effect-ui/shell-channel.ts, apps/web/src/web/shell/page-registry.ts, apps/web/src/web/ui/toast.ts, apps/web/src/web/effect-ui/slot-items.ts, apps/web/src/web/shell/children.ts, apps/web/src/web/views/thread-list-component.ts, apps/web/src/web/shell/thread/thread-view-part.ts, apps/web/src/web/entry.ts
- Failing-first: test: two shell roots in one test file publishing different `activeThreadId` — the second thread list must not see the first's snapshot (fails today, both read `shellChannel`).

##### web-5. `Effect.promise` around work that can reject (defects instead of failures) (impact: medium; category: Error)

- Evidence: apps/web/src/web/page-agent.ts:230 — `Effect.promise(() => tool.execute(dispatch.input))`; the outer `Effect.catch`/`Stream.catch` (:256,:260) do not catch defects, so a throwing tool kills the pairing stream
- Evidence: apps/web/src/web/views/markdown-view.ts:36 — `Effect.promise(() => MermaidDocument.diagram(source))`
- Evidence: apps/web/src/web/install.ts:41-48 — `await event.prompt()` can reject (no user gesture / already used)
- Evidence: ~25 dynamic `import()` chunk loads via `Effect.promise` (top: apps/web/src/web/shell/thread/thread-view-part.ts:41, apps/web/src/web/shell/theme-part.ts:51, apps/web/src/web/views/composer-component.ts:62, packages/docklayout/src/store.ts:32, apps/web/src/web/shell/plugin-contributions.ts:57) — a failed chunk fetch after deploy is a defect, not a recoverable "reload" failure
- Why it matters: rejections bypass every typed handler and surface as unhandled defects/dead fibers instead of recovery text.
- Fix: `Effect.tryPromise({ try, catch: cause => new <Tagged>({ cause }) })` with a `ChunkLoadFailed` `Schema.TaggedError` (hint: "reload the page") shared in `packages/web-plugin/src/errors.ts`; `PageToolFailed` for tool.execute mapped to `refusal(...)`.
- Own: apps/web/src/web/page-agent.ts, apps/web/src/web/views/markdown-view.ts, apps/web/src/web/install.ts, packages/web-plugin/src/errors.ts, packages/docklayout/src/store.ts, apps/web/src/web/shell/thread/thread-view-part.ts
- Failing-first: test: page-agent `run` with a registered tool whose `execute` rejects must return `{ _tag: 'Refused' }` (today: defect).

##### web-6. `Effect.runPromise`/`runSync`/`runFork` inside library code (impact: medium; category: R)

- Evidence: apps/web/src/web/ui-control/run-command.ts:28-41 — builds a fresh `makeWebUiController` and `runSync`s it per palette command (new log/revision each call; WebMCP's controller in apps/web/src/web/page-agent.ts:165 is a separate instance → two command logs for one page)
- Evidence: apps/web/src/web/page-agent.ts:145,177 — `Effect.runPromise` / `Effect.runSync(controller.snapshot())` inside the stream
- Evidence: apps/web/src/web/views/draft-sync.ts:163,169,191 and apps/web/src/web/views/cursor-overlay.ts:162 — detached `Effect.runFork` with no scope; fibers outlive unmount
- Evidence: packages/docklayout/src/ui/sources.ts:255,333 — `runFork`/`runPromise` in the frame bridge and loaders; apps/web/src/web/views/markdown-view.ts:81
- Evidence: apps/web/src/web/effect-ui/panel-channel.ts:27,33, apps/web/src/web/effect-ui/shell-channel.ts:34,40 — `runSync(SubscriptionRef.*)` to fake a sync API
- Why it matters: lost interruption (work keeps running after a panel closes), no tracing/span parent, controller state split per call.
- Fix: one `WebUiController` service (`Context.Service`, `Layer.effect` in the shell root) used by both palette and WebMCP; in draft-sync/cursor-overlay take a `Scope` and use `Effect.forkIn(scope)` (or `FiberSet.makeRuntime` once per binding); in sources.ts frame bridge use `Effect.runtime` captured once in the `Mount.makeStream` effect (`Runtime.runFork(rt)`); channels use `SubscriptionRef.makeUnsafe`/`Effect.sync` within `Effect` callers.
- Own: apps/web/src/web/ui-control/run-command.ts, apps/web/src/web/ui-control/controller.ts, apps/web/src/web/page-agent.ts, apps/web/src/web/shell/shell-update.ts, apps/web/src/web/views/draft-sync.ts, apps/web/src/web/views/cursor-overlay.ts, packages/docklayout/src/ui/sources.ts
- Failing-first: test: run `page.X` via palette then read the WebMCP controller's log — must contain the palette record (fails today: separate controllers); draft-sync: close the binding while a `draftsUpdate` is in flight and assert no `emit` after close.

##### web-7. Stringly `invokeById` with locally re-declared answer Schemas (impact: medium; category: TypeHole)

- Evidence: 12 call sites, 10 op ids; top: apps/web/src/web/views/profiles-component.ts:58,62,117,140 (local `ProfileList`/`ProfileDocument` :17-43 mirror plugins/config/src/profile-contracts.ts)
- Evidence: apps/web/src/web/views/composer-presence.ts:13,32 — local `PresenceAnswer` mirrors plugins/presence/src/contracts.ts
- Evidence: apps/web/src/web/shell/chrome-parts.ts:185 (`onboarding.status`), apps/web/src/web/shell/thread/thread-view-part.ts:214 (`participants.resolve`), apps/web/src/web/views/starter-tasks.ts:66 (`starters.list`, `Effect.orElseSucceed(() => null)` swallows all failures)
- Why it matters: op renames and output-shape changes are not caught by typecheck; local Schemas drift from the contracts.
- Fix: give each plugin a browser-safe `./contracts` subpath (Schema + `defineOperation` only, no runtime imports) and call `client.invoke(op, input)`; delete the local mirrors. Where bundle size forbids it, import only the output Schema from the contract module.
- Own: apps/web/src/web/views/profiles-component.ts, apps/web/src/web/views/composer-presence.ts, apps/web/src/web/shell/chrome-parts.ts, apps/web/src/web/shell/thread/thread-view-part.ts, apps/web/src/web/shell/thread/attachment-io.ts, apps/web/src/web/views/starter-tasks.ts, apps/web/src/web/views/cursor-overlay.ts, plugins/config/src/profile-contracts.ts
- Failing-first: type-level: rename a field in `ProfileRow` of plugins/config contracts — web must fail typecheck (passes today).

##### web-8. `IslandParams` is `Record<string,string>`; panel params JSON-stringified then hand-read (impact: medium; category: TypeHole)

- Evidence: packages/web-plugin/src/island.ts:6 — `Context.Service<IslandParams, Readonly<Record<string, string>>>`
- Evidence: apps/web/src/web/shell/children.ts:30-31 and packages/docklayout/src/ui/view.ts:500 — `paramsText` JSON.stringifies non-string `Schema.Json` params (duplicated helper)
- Evidence: 7 islands read `params['threadId'] ?? ''` by hand; top: apps/web/src/web/views/islands/review-component.ts:62, apps/web/src/web/views/islands/approval-mode-component.ts:58, apps/web/src/web/views/islands/portals-component.ts:116,173, apps/web/src/web/views/islands/checkpoints-component.ts:46, apps/web/src/web/views/islands/side-chat-component.ts:59
- Why it matters: a missing/misspelled param silently becomes `''` and the island queries thread `''`; non-string params round-trip through JSON text.
- Fix: `IslandModule.params?: Schema.Struct` (like `urlParams`); host decodes panel params once with it and provides typed `IslandParams<A>`; islands `yield* params` typed. One shared `paramsText` (or none once decoded).
- Own: packages/web-plugin/src/island.ts, packages/docklayout/src/ui/sources.ts, packages/docklayout/src/ui/view.ts, apps/web/src/web/shell/children.ts, apps/web/src/web/effect-ui/slot-items.ts, apps/web/src/web/views/islands/review-component.ts
- Failing-first: test: open the review island with params `{}` — must render a decode refusal with hint, not query thread `''`.

##### web-9. Requirements collapse to `any` for lazy plugin components (casts to hide it) (impact: medium; category: TypeHole)

- Evidence: apps/web/src/web/entry.ts:171-173 — comment "Some children infer their requirements as `any`"; mount typed `Effect.Effect<unknown, never, Scope.Scope>` by annotation
- Evidence: apps/web/src/web/replay/page.ts:195-197 — `player as Effect.Effect<never>` with SAFETY note about `any` requirements
- Why it matters: any service a lazy slot child needs is never checked; a missing provide is a runtime "service not found" defect.
- Fix: type `Component.lazy` children with explicit `R` (`ShellBodyRequirements` from apps/web/src/web/shell/shell-layout.ts:16) in slot-items.ts/children.ts, so the root's R is exact; remove the cast and the annotation.
- Own: apps/web/src/web/effect-ui/slot-items.ts, apps/web/src/web/shell/children.ts, apps/web/src/web/entry.ts, apps/web/src/web/replay/page.ts, apps/web/src/web/shell/shell-layout.ts
- Failing-first: type-level: delete `as Effect.Effect<never>` in replay/page.ts — must fail typecheck after the fix only if a real service is missing (today `any` passes anything).

##### web-10. Local TS interfaces duplicate the `UiContribution` Schema (impact: low; category: TypeHole)

- Evidence: packages/docklayout/src/ui/body.ts:38-71 — `PanelKind` / `SlotItem` re-declare id/title/icon/multiple/rail/plugin/slot/before/after/rank of packages/docklayout/src/contracts.ts:56-81
- Evidence: packages/docklayout/src/ui/sources.ts:44,375-395 — `Mutable<…>` drafts copy fields one by one
- Why it matters: a new contract field (e.g. a new placement flag) is silently dropped by `kindOf`/`itemOf`.
- Fix: derive `PanelKind<R> = Omit<Extract<UiContribution,{_tag:'PanelKind'}>, '_tag'|'source'> & { body?, instanceKey? }` (same for SlotItem) and build with `Struct.omit`.
- Own: packages/docklayout/src/ui/body.ts, packages/docklayout/src/ui/sources.ts, packages/docklayout/src/contracts.ts
- Failing-first: type-level: add an optional field to the `PanelKind` contract struct — `kindOf` must expose it without edits.

##### web-11. Plain `Error` subclasses / `new Error` in Effect paths (impact: low; category: Rule)

- Evidence: apps/web/src/web/effect-ui/slot-items.ts:14 (`SlotItemGone extends Error`), apps/web/src/web/ui-control/commands.ts:98 (`WebCommandCatalogError extends Error`), apps/web/src/web/ui-control/controller.ts:44 (`WebUiControllerDefect`, used with `Effect.die` — invariant, acceptable)
- Evidence: apps/web/sandbox/islands.ts:35, apps/web/sandbox/viewer.ts:249-258 — `Effect.tryPromise({ catch: () => new Error(...) })`
- Evidence: apps/web/src/web/shell/plugin-contributions.ts:31 — `Promise.reject(new Error(...))`
- Why it matters: untagged errors cannot be `catchTag`ged and carry no hint field (AGENTS rule: recovery path).
- Fix: `Schema.TaggedError` with `message`+`hint` for `SlotItemGone`, `WebCommandCatalogError`, sandbox fetch failures (`SandboxReadFailed`).
- Own: apps/web/src/web/effect-ui/slot-items.ts, apps/web/src/web/ui-control/commands.ts, apps/web/sandbox/viewer.ts, apps/web/sandbox/islands.ts, apps/web/src/web/shell/plugin-contributions.ts
- Failing-first: type-level: `Effect.catchTag('SlotItemGone', …)` compiles only after the fix.

##### web-12. Hand-rolled `fetch` + manual JSON sniffing instead of `HttpClient` + Schema (impact: low; category: Error)

- Evidence: apps/web/src/web/views/discover-component.ts:102-118 — `Effect.promise(async () => fetch…)`, `body.trimStart().startsWith('{')`, then carries raw `json: body` string in a Message
- Evidence: apps/web/src/web/views/onboarding-component.ts:105-121 — same fetch/sniff; every failure → `{}` silently
- Evidence: apps/web/src/web/replay/page.ts:53 — `throw new Error` on non-ok response
- Why it matters: no span/retry/interruption; errors flattened into `{}` hide a broken catalog build.
- Fix: one `readCatalog` `Effect.fn('catalog read')` using `HttpClient` (FetchHttpClient layer at the entry) + `HttpClientResponse.schemaBodyJson(Projection)`, failing with `CatalogUnreachable` tagged error; both views consume it.
- Own: apps/web/src/web/views/discover-component.ts, apps/web/src/web/views/onboarding-component.ts, apps/web/src/web/entry.ts
- Failing-first: test: serve a 200 HTML page at catalog.json — onboarding must surface a `CatalogUnreachable` hint (today: silently `{}`).

##### web-13. Silent catch-alls (impact: low; category: Error)

- Evidence: apps/web/src/web/views/usage-component.ts:90 — titles failure → `{}`; apps/web/src/web/views/islands/portals-component.ts:124 → `0`; apps/web/src/web/views/shared-composer.ts:46 and apps/web/src/web/views/composer-presence.ts:44 → `undefined` (documented as hints); apps/web/src/web/shell/theme-part.ts:121 → `none`
- Why it matters: `Effect.catch(() => …)` also swallows auth/transport errors that should show the connection notice.
- Fix: narrow to `Effect.catchTag('OperationNotFound' | 'OperationDenied', …)` (absent plugin) and let `ClientError` propagate; needs web-2's typed `E`.
- Own: apps/web/src/web/views/usage-component.ts, apps/web/src/web/views/islands/portals-component.ts, apps/web/src/web/views/shared-composer.ts, apps/web/src/web/views/composer-presence.ts, apps/web/src/web/shell/theme-part.ts
- Failing-first: test: usage island with a client failing `Unauthenticated` must show the session-ended remedy, not blank titles.

##### web-14. `Effect.fn` + spans almost absent in UI effectful functions (impact: low; category: Rule)

- Evidence: only 5 `Effect.fn` in slice (apps/web/src/build.ts:41, apps/web/sandbox/serve.ts:83, apps/web/src/bundle-size.ts:168, packages/docklayout/src/serve-ui.ts:36, apps/web/src/dev.ts:177); kernel-calling helpers are plain arrows returning `Effect.gen` (e.g. apps/web/src/web/views/composer-presence.ts:31, packages/docklayout/src/store.ts:35, apps/web/src/web/views/mention-rows.ts:109, apps/web/src/web/shell/thread/attachment-io.ts:37)
- Why it matters: page-side kernel calls have no client span to correlate with server traces (`traces-first`).
- Fix: wrap module-level effectful helpers that do I/O in `Effect.fn('<subject> <verb>')`; leave pure view code alone.
- Own: apps/web/src/web/views/composer-presence.ts, packages/docklayout/src/store.ts, apps/web/src/web/views/mention-rows.ts, apps/web/src/web/shell/thread/attachment-io.ts
- Failing-first: test: with a tracer layer, a mention lookup records a `mention rows load` span.

Counts: R 3 (web-1,4,6), Layer 0, Error 4 (web-2,5,12,13), TypeHole 5 (web-3,7,8,9,10), Rule 2 (web-11,14).

Clean: no `node:*` imports in slice; no `as any` / `as unknown as` / explicit `: any` (2 hits are doc text); no `ManagedRuntime`, `Layer.fresh`, `catchAll`/`catchCause`; no raw `JSON.parse` in source (1 hit is a markdown report); `Effect.provide` only at entry points (entry.ts:173, dev.ts:344, sandbox/main.ts:73) plus scoped island/replay mounts; connection layer built once per page (`Layer.build` in entry.ts:170); `Effect.die` uses are true invariants (controller.ts:56,146; dev.ts:205 is a CLI flag check); domain errors that exist use `Schema.TaggedError` (14 classes); services use `Context.Service`; test layers use real `scene.client` transports (no fake KernelClient divergence; docklayout memoryStore is a pure stand-in for `browserStore`).

### Appendix — tooling

#### Effect audit — tooling slice (tooling/, bench/, verification/, acceptance/, evals/, examples/; poc/ = PoC, out of scope)

Scope: 397 .ts files. bench/* are measurement entry points (runPromise/runMain, casts, `new Error` there = script-level, low).

##### tooling-1. `Effect.promise` around APIs that reject (defect instead of typed failure) (impact: medium; category: Error)

- Evidence: tooling/cache/cache.ts:172 — `Effect.promise(() => createVitest(...))`; also :176 `vitest.standalone()`, :177 `globTestSpecifications`, :203 `runTestSpecifications`
- Evidence: tooling/composition/inventory.ts:97 — `Effect.promise(() => build({...}))` (rolldown build rejects on syntax/resolve errors)
- Evidence: tooling/regen/alias-levels.ts:18 and tooling/cli-exposed-snapshot/main.ts:88-89 — dynamic `import()` via `Effect.promise`
- Evidence: verification/src/scratch/drive.ts:272, remote.ts:273, checks/agent-events.ts:65,73 — `close()` finalizers via `Effect.promise` (acceptable in release, listed for completeness)
- Why it matters: a vitest config error / bundle failure becomes an untyped defect with a stack, no `hint`; bypasses the gate's own `*Failure` + hint path (golden rule 11).
- Fix: `Effect.tryPromise({ try, catch: e => new CacheFailed/InventoryFailed({ message, hint }) })` using the existing Schema.TaggedError of each tool; keep `Effect.promise` only for `close()` in finalizers.
- Own: tooling/cache/cache.ts, tooling/composition/inventory.ts, tooling/regen/alias-levels.ts, tooling/cli-exposed-snapshot/main.ts
- Failing-first: tooling/cache test: run `vitestCached` with a project name that does not exist → expect `Exit.isFailure` with tagged error (today: Die).

##### tooling-2. Plain `Error` / `Effect.die` for domain failures where tagged errors are the convention (impact: medium; category: Error)

- Evidence: tooling/fleet-lead/lock.ts:63,71,83 — `Effect.fail(new Error("Recovery guard … busy or stale"))` (lock contention is a domain outcome)
- Evidence: tooling/fleet-lead/measure-scratch-memory.ts:349,375 — `Effect.die(new Error("pid … vanished"))`, `Effect.die(new Error("no ws:// line"))`
- Evidence: tooling/caps-ratchet/main.ts:11,19,34,42,55 — `Effect.fail(new Error(...))`, `catch: error => new Error(...)`
- Evidence: tooling/composition/inventory.ts:193 — `Effect.fail(new Error("unknown argument …"))`
- Why it matters: callers can't `catchTag` lock-busy vs holder-corrupt; no `hint` field; the rest of the slice (80 `Schema.TaggedError` classes) already does this right.
- Fix: `class LockBusy/LockHolderCorrupt extends Schema.TaggedError` (message, hint) in fleet-lead/lock.ts; `ScratchMemoryFailure` for measure-scratch-memory (fail, not die); `RatchetFailure` in caps-ratchet; `UsageError` in inventory.
- Own: tooling/fleet-lead/lock.ts, tooling/fleet-lead/measure-scratch-memory.ts, tooling/caps-ratchet/main.ts, tooling/composition/inventory.ts
- Failing-first: tooling/fleet-lead/test: pre-create `<lock>.recovery`, `acquireLock` → assert `error._tag === 'LockBusy'` (today: plain Error, no _tag).

##### tooling-3. JSON hand-decoded / cast instead of Schema decode (impact: medium; category: TypeHole)

- Evidence: verification/src/checks/machine-handoff.ts:31-50 — `JSON.parse(text)` then `isRecord`/`typeof` checks and `throw new Error` (throws inside effect code = defect)
- Evidence: tooling/ci-circleci/throttle.ts:483 — `JSON.parse(trimmed)` + `'message' in parsed` narrowing in try/catch
- Evidence: bench/payload/measure.ts:25, node.ts:82, browser.ts:79, wire.ts:202,219,251 — `JSON.parse(...) as {...}` / `as Schema.Json` (6 sites)
- Evidence: bench/schema-compilers/run.ts:135 `as WorkerResult`; bench/web-open/open.ts:155, bench/perf-budgets-2026-11-25/thread-switch.ts:112 `as { url: string }`
- Why it matters: machine-handoff is a periodic verification check — a schema drift in the journey evidence surfaces as a thrown defect, not a CheckFailure with evidence; bench casts silently accept stale fixtures.
- Fix: `Schema.decodeUnknownEffect(Schema.fromJsonString(HandoffEvidence))` with a Struct for directions/gates, mapError → CheckFailure; throttle: `Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ message: Schema.String })))`; bench: one `Schema.fromJsonString(Struct)` per fixture/READY line (bench/memory/compare.ts:27 already does it).
- Own: verification/src/checks/machine-handoff.ts, tooling/ci-circleci/throttle.ts, bench/payload/{measure,node,browser,wire}.ts, bench/schema-compilers/run.ts
- Failing-first: verification test: evidence `{ "directions": [{"direction":"forward","verdict":"moved","bytes":"x"}] }` → expect `Exit.fail(CheckFailure)` (today: Die from thrown Error).

##### tooling-4. Effectful functions without `Effect.fn`/spans (impact: low; category: Rule)

- Evidence: 264 `=> Effect.gen(` arrows vs 57 `Effect.fn(` and 11 `withSpan` in tooling/ + verification/
- Top: tooling/land/jj.ts (20), tooling/gate-cache/cache.ts (10), tooling/land/main.ts (9), tooling/land/gates.ts (9), tooling/fleet-lead/main.ts (9)
- Why it matters: `mao traces`/traces-first can't attribute slow land/gate runs to a unit; AGENTS rule 3 (one span per spawn/fetch).
- Fix: convert the spawn/fs units (jj.ts runners, gate runner, gate-cache fingerprint) to `Effect.fn('<subject> <verb>')`; leave tiny pure helpers.
- Own: tooling/land/jj.ts, tooling/land/gates.ts, tooling/land/main.ts, tooling/gate-cache/cache.ts, tooling/fleet-lead/main.ts
- Failing-first: type-level/lint: antislop rule "Effect.gen arrow returning from exported const" ratchet count drops; or test capturing spans via a Tracer layer asserts a `jj run` span exists.

##### tooling-5. Silent error swallowing that changes behavior (beyond documented best-effort) (impact: low; category: Error)

- Evidence: tooling/land/gates.ts:562 — `hasSelector` `.pipe(Effect.orElseSucceed(() => false))` also swallows a malformed package.json decode → silently falls back to `vitest related`
- Evidence: tooling/gate-cache/cache.ts:150-151 — write errors `Effect.ignore` (documented); :257 `Schema.encodeUnknownEffect(...).pipe(Effect.orDie)` — encode failure of a gate value is a defect
- Evidence: verification/src/scratch/drive.ts:93,95,103,183,329 — Playwright `.catch(() => undefined/true/'')` (diagnostic path, OK)
- Why it matters: a broken package.json changes which tests land runs without a word; encode die kills the land run with no hint.
- Fix: in hasSelector catch only `PlatformError` NotFound (`Effect.catchTag`), let SchemaError surface as a gate failure; gate-cache: map encode error to `GateCacheFailure` or skip caching with a log line.
- Own: tooling/land/gates.ts, tooling/gate-cache/cache.ts
- Failing-first: land gates test: package.json `{"scripts": 3}` → expect failure naming package.json (today: selector silently off).

##### tooling-6. Services threaded as plain function args instead of R (impact: low; category: R)

- Evidence: tooling/fleet-lead/measure-scratch-memory.ts:219,229,249,273 — `(fs: FileSystem.FileSystem, …)`
- Evidence: tooling/land/main.ts:77,102 — `(fs, path, cwd, name)`; tooling/land/queue.ts:60 `(path: Path.Path, …)`; evals/tool-search/run.ts:56 `(kernel: KernelShape, …)`
- 11 sites total.
- Why it matters: positional multi-arg APIs (style rule 7) and dependency hidden from the type; harder to swap per test.
- Fix: `yield* FileSystem.FileSystem` / `Path.Path` inside each `Effect.fn`; single object arg for the rest.
- Own: tooling/fleet-lead/measure-scratch-memory.ts, tooling/land/main.ts, tooling/land/queue.ts, evals/tool-search/run.ts
- Failing-first: type-level: signatures show `FileSystem.FileSystem` in R (`Effect.Effect<_, _, FileSystem.FileSystem>`).

##### tooling-7. Nested runtime / casts at Playwright & scene boundaries (impact: low; category: R|TypeHole)

- Evidence: verification/src/scratch/drive.ts:307 — `await Effect.runPromise(Effect.result(waitConnected(...)))` inside an `Effect.tryPromise` within an Effect.fn (second runtime; loses fiber context, tracer, interruption)
- Evidence: verification/src/scratch/drive.ts:195 — `role as Role` (SAFETY-commented; flag is user input)
- Evidence: tooling/ui-scenes/kernel.ts:86 — `Effect.runSync(Queue.poll(...))` in a sync getter; :51 `Stream.empty as Stream<A>`, :126 `callInput as SceneRefusal['input']` (SAFETY-commented); :137-144 `invokeById(operation: string, …)` stringly invoke (mirrors TransportClient contract, out of slice)
- Why it matters: drive.ts nested run drops interruption: a Ctrl-C mid-wait leaves the page/browser poll running until timeout.
- Fix: split the async block in drive.ts into Effect steps (`Effect.tryPromise` per Playwright call) and `yield* waitConnected` directly; decode `--role` with `Schema.Literals(ariaRoles)` at CLI parse.
- Own: verification/src/scratch/drive.ts, tooling/ui-scenes/kernel.ts
- Failing-first: drive test: interrupt the fiber during `waitConnected` → assert page closed promptly (today: waits for timeout).

Counts: R 2 (tooling-6, tooling-7 part) · Layer 0 · Error 3 (tooling-1, -2, -5) · TypeHole 2 (tooling-3, tooling-7 part) · Rule 1 (tooling-4)

Clean: no `node:*` imports in slice (0); no `as unknown as`, no `as any`/`: any` (only in comments); no ManagedRuntime, no runFork; no `Layer.fresh`; layers built once at entry points (`Layer.mergeAll(NodeServices.layer, …)` in each main.ts/run.ts, evals/src/runner.ts:205-265 per-case layer is per eval run = intentional isolation); runPromise/runSync only in entry points / vitest globalSetup (tooling/test-leaks/global.ts, acceptance/support/bundle-teardown.ts) and benches; resources use `Effect.acquireRelease`/`addFinalizer` (drive.ts:263, startup.ts:331, web-plugins.ts:135, measure-scratch-memory.ts:303); 80 `Schema.TaggedError` classes, no `Data.TaggedError`/`extends Error`; most `orElseSucceed` sites are documented best-effort reads (exists/readFile/realPath); antislop fixtures/bad intentionally violate rules (ignored); poc/ not audited (PoC).
