# Universal operations

User requirement (T:3953): make **EVERYTHING** action/workflow/automation based — fetching the thread list is the output of a configured default; a New Thread button calls a configured operation with a custom IF or a custom sequence of actions, so plugins become fine-grained: override the default or add behavior on top.

## Boundary (`MUST`, ratified 2026-11-23)

**Any function that could be seen as business logic is an operation**, overridable and extendable. Rule of thumb: if a user, operator or plugin author could reasonably want to change, guard, enrich or observe what it does, it is an operation.

Not operations: pure helpers with no domain meaning (string formatting, parsing utilities), and UI-local view state (a popover is open, a hover). The fast-path rule keeps this cheap: an operation with no contributions compiles to its implementation, so being an operation costs nothing (see [Fast path](#fast-path)).

## Vocabulary (`DECIDED` 2026-11-23; naming still revisitable)

| Term         | Meaning                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------- |
| Operation    | Named, typed behavior: input, output, error, kind. Pure or effectful, local, remote or composed.                 |
| Contribution | A plugin's or user's addition to an operation in one phase (guard, mapper, decorator, implementation, observer). |
| Plan         | The compiled, ordered pipeline of contributions for one operation in one scope.                                  |
| Workflow     | An operation implemented by composing other operations; may be long-running and durable.                         |
| Automation   | `WHEN` (event/schedule/signal) + optional `IF` + `THEN` operation/workflow.                                      |
| Run          | One invocation: participant, scope, input, plan hash, generation, history, output.                               |
| Activity     | Independently schedulable/retriable step of a durable run.                                                       |
| Signal       | External input into a waiting run.                                                                               |

These are semantic concepts, not mandated classes. Reuse Effect primitives where they fit.

Operation, workflow and automation are one model: a workflow is an operation; an automation invokes an operation. UI, CLI, agents, SDK, peers and automations invoke the same configured behavior.

## Operation kinds (`DECIDED` 2026-11-23)

| Kind           | Shape                               | Example                            |
| -------------- | ----------------------------------- | ---------------------------------- |
| `query`        | request → response, no side effects | `threads.get`                      |
| `mutation`     | request → response, side effects    | `threads.create`                   |
| `stream`       | request → stream of elements        | `models.invoke` token stream       |
| `subscription` | snapshot + deltas, live             | `threads.list` in a multiplayer UI |

Live reads are first-class: a UI list is a subscription, so filtering/enriching a list must decorate both snapshot and deltas consistently. Contracts are defined with Effect Schema so they are serializable across process, machine and language boundaries (WASM, Lua, remote peers).

An operation that writes files a person would review says so with `changesFiles`, the input field that names the place
(`DECIDED` 2026-12-27, orchestrator). The approval mode and a shared thread's rule read it, so a plugin's own tool asks like a file
edit and neither rule lists its id. Where the call writes files only when that field is given, it says `onlyWhenNamed` and asks only
then. An operation that asks for another reason says so with `asksAs`, what it does as the end of a sentence ("publishes a branch"):
it asks like a command, so `auto-edit` asks and full access does not, and the question uses those words. It asks agents: a server's
own job (a service) and a trigger a person made go on, and an automation that names nobody counts as an agent's. A call that can also only show what it would do names the fields that tell: `onlyWith` lists
the ones that make it act, `unless` the one that keeps it a preview, and a preview asks nothing. A call that can reach another
installation names the field with its address (`elsewhere`): it asks where that is a `notre://` address of an installation other than
this one, or a thread or run of a paired server (`server:<name>/…`), and the question shows the address. A run stands for the
thread it works in, and one that can not be read asks. An `agent` the call names counts like the address. A turn that works in a
thread of another installation writes plain text there unasked; anything else, or a second address, asks. What the server itself
writes for a turn into its own thread (a question's row, a review's card, a helper's result) says so with `AskedAddress.ownRow`. A subscription
for a thread of another installation asks each time one is made (`threads.subscribe`, `standing`), also from a turn that works in that thread; its notices then go there unasked. What changes the code that runs here
(plugins, packs, presets, MCP servers) or runs on another machine declares it. An action asks once: the operations it calls to do its
work run in its plugin's own name for the same person (`Participants.asPartOf`), so the one yes covers them, and every right still
follows that person. A service's own call stays its own, so a server's job keeps acting for whom it acted for. A command or text the
caller passes through is not such work: it is asked about by what it says. A tool that changes something and says nothing of it is
asked about in general words, in the same cases and whoever wrote it; one offered to nobody, or marked as reading only, is not. The
built-in tools that ask nobody (an agent's own plan, notes, messages and helpers, what refuses an agent itself) stand in one list
with the reason, `plugins/tools-core/src/unasked.ts`, and a test keeps it complete (D195). A plugin's switch, its settings, a settings
import, a changed setting, a profile and a saved agent refuse what only a person changes before anyone is asked
(`PersonSettings.verdict`). A run an agent starts itself (`runs.start`) asks where the operation its kind names as the one that
starts it (`startOperation`) asks, and the question says what that one does; the start that operation makes says so
(`StartedKind.startedBy`) and asks nothing more. Where that operation asks only for another installation, the thread the run works in
decides, and a turn's own calls into its thread say so with `AskedAddress.partOf`. A run an agent forks, resumes or retries asks like
the start of its kind; one its own turn started, or one of its own thread, asks nothing. The kernel only carries the fields.

## Prior art (research summary)

Full comparison with source paths and URLs: [research-hook-composition.md](sources/research-hook-composition.md). Key observations:

| System                           | Composition                                                     | Order                                            | Replace conflict                                                                       | Main failure                                                                           |
| -------------------------------- | --------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Cordis / DSH                     | `emit`/`serial`/`bail`/`waterfall`, services `provide`/`inject` | registration order, `prepend` only               | nearest provider / last provision wins                                                 | load-order dependence; a waterfall listener skipping `next()` silently vetoes the rest |
| dshfiles in practice             | waterfall "intent" events, slots                                | load order + ad-hoc `order` fields reinvented 3× | **forking** (28 plugins vendor native source)                                          | missing seams force forks; reload tears down before replacing                          |
| opencode v2                      | replayable state transforms, mutable hook events                | setup order                                      | last mutation wins                                                                     | reloading plugin _k_ re-runs every plugin after _k_                                    |
| Claude Code / Codex hooks        | event → matcher → handlers (shell/HTTP/MCP)                     | **parallel**, no chaining                        | decision lattice `deny > defer > ask > allow`; parallel input rewrites unspecified     | regex matchers over-match; ignored matchers are silent                                 |
| pi                               | notify / mutate / chain / gate / last-override per event        | load then registration order                     | same-name tool silently replaces built-in                                              | mutation leaks between handlers                                                        |
| Effect 4                         | `Layer`, `RpcMiddleware`, `ExecutionPlan`, `Graph.topo`         | insertion order                                  | right side wins silently                                                               | middleware sees a stream as one effect                                                 |
| tapable                          | sync/async × bail/waterfall/loop                                | `stage` number + `before`                        | first bail wins                                                                        | unknown `before` ignored; stage wars                                                   |
| Nix modules                      | typed options + merge functions                                 | `mkBefore`/`mkAfter` for lists                   | named priorities (`mkForce`/`mkDefault`); **unresolved tie = error naming every file** | magic numbers                                                                          |
| Kubernetes admission             | mutating → schema validation → validating                       | mutators unspecified; reinvocation               | any deny rejects                                                                       | order-dependent mutators                                                               |
| Fastify                          | fixed lifecycle phases, encapsulated contexts                   | registration within phase                        | duplicate decorator **throws**                                                         | accidental encapsulation                                                               |
| Envoy                            | filter chain, per-frame stream filters                          | configured list, reverse on response             | per-route override                                                                     | buffering limits                                                                       |
| WordPress / Rails / Emacs advice | priority hooks / callbacks / advice combinators                 | integers / definition order / depth              | last wins                                                                              | priority wars, action at a distance                                                    |

Lessons:

1. Implicit load/registration order is the main bug source. Order must come from declared data.
2. Free integer priorities escalate. Use a few named levels.
3. Silent last-wins is the worst replace policy. Unresolved ties are errors (Nix, Fastify).
4. Unrestricted mutable events make every handler order-dependent. Use fixed phases, each with a narrow power; make commutative phases unordered.
5. Dangling references (`before: unknownId`) must be reported.
6. Short-circuit must be explicit, never a forgotten `next()`.
7. Streams need per-element transforms with backpressure.
8. Hot reload must build the new generation before closing the old one.
9. If seams are too coarse, people fork. dshfiles is the proof.
10. Debugging needs a static plan view plus runtime decision records.

## Composition design (`PREFERRED`; ratified direction 2026-11-23, details `OPEN`)

### Phases

Each operation has fixed phases. Each phase has one narrow power.

| #   | Phase      | Contribution does                                                             | Combination                                                 | Ordered? |
| --- | ---------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------- | -------- |
| 1   | `match`    | static key (e.g. tool name) + optional predicate                              | compiled dispatch table                                     | no       |
| 2   | `admit`    | returns `Allow` / `Ask` / `Defer` / `Deny` + reason                           | lattice `Deny > Defer > Ask > Allow`, parallel, fail closed | no       |
| 3   | `prepare`  | `Input → Input`, schema-validated                                             | sequential; `admit` re-runs once if input changed           | yes      |
| 4   | `around`   | `(next) => run`: retry, cache, timeout, rate-limit, branch                    | onion; explicit `respond` short-circuit                     | yes      |
| 5   | `impl`     | exactly one implementation                                                    | replace policy below                                        | n/a      |
| 6   | `finalize` | `Output → Output`, or per-element stream mapper                               | sequential, reverse of `around`                             | yes      |
| 7   | `observe`  | taps inputs/outputs/errors/elements; cannot change results; isolated failures | unordered, off the hot path                                 | no       |

`after-commit` effects (notifications, indexing) are `observe` or durable follow-up activities, never part of the transaction that produces the result. A call made inside its caller's transaction is no exception: its `Succeeded` reaches observers once that transaction commits and never when it rolls back, every other event at once, and none of them runs in the transaction (`ObserverStart`, provided by `@notrecode/storage/observer-start`).

Combinators (`branch`, `sequence`, `parallel`, `fallback`) are implementations built from other operations — e.g. `impl: fallback(models.invoke.anthropic, models.invoke.deepseek)` on Effect `ExecutionPlan` — not hooks.

### Ordering (`prepare`, `around`, `finalize` only)

1. Contributions declare a **named band**, closed enum: `outermost | policy | caching | resilience | default | transport | innermost`. No numbers.
2. Within a band, `before`/`after` constraints by contribution id; topological sort (`Graph.topo`).
3. Cycle → error naming the cycle. Constraint on an unknown id → diagnostic (error in strict mode).
4. Remaining ties: scope authority, then specificity, then stable id `pluginId/contributionId`. Load order never decides, so reloading one plugin never reorders others.

### Replace policy (Nix-style)

1. Every `impl` candidate has a strength: `default` (baseline shipped by a plugin), `normal` (plugin or user choice), `force` (installation/org policy).
2. Winner: highest strength → most specific scope → explicit `overrides: ["pluginA/impl"]` edge.
3. Still tied → **resolution error** listing every candidate and its source. Never silent. A reload that introduces a conflict is rejected and the previous generation stays active.
4. The winner receives `previous`, so a replacement can delegate to what it shadows (decorate-by-replacement).

### Scopes

Two axes, kept separate:

1. **Specificity** decides among normal choices: `thread > project > user > org > installation` (`DECIDED` 2026-11-23). Project beats user, like Claude Code and git config, because a repository's needs are more specific than a person's defaults. Agents are **participants, not scopes**: a contribution targets an agent through its matcher (`match.participant`), the same way it targets a tool name.
2. **Authority** decides who may lock: `force` and `locked` guards from higher scopes cannot be removed by lower ones.

Guards and observers accumulate across scopes; a lower scope opts out only where the higher scope allows it.

### Configuration merge

Per-field merge strategy declared on the Schema (Effect `Combiner`/`Reducer`): `unique` (conflict = error, default), `override`, `union`, `ordered` (before/default/after buckets, never import order), `deep`. Every resolved value keeps provenance (scope + file).

Compositions are data: stored, versioned, diffed and rolled back like code. Format (`DECIDED` 2026-11-24): TS modules for plugins; `notrecode.composition` v1 (JSON/YAML) for user/agent-authored compositions, applied by the kernel's `arrangeContributions` seam ([plugins/compositions](../plugins/compositions/README.md)).

### Streams and subscriptions

Streams (`stream` and `subscription`) use the same six unified phases as unary operations (`packages/kernel/src/contribution.ts`), with `impl` and `around` operating on `Stream.Stream`:

1. `admit` guards before the stream starts (refusing guards emit `Denied` or `Asked` to observers).
2. `prepare` transforms the input before `around` and `impl`.
3. `around` (`wrap(next) → next`) wraps the stream lifecycle (auth, reconnect, retry, sharing).
4. `impl` (`run(input, previous)`) produces the stream; replacement can delegate to `previous`.
5. `finalize` (`map(output, input) → output`) transforms per element with backpressure.
6. `observe` (`tap(event) → void`) sees `Started`, one `Element` per element, then `Completed { elements }` or `Failed`.
7. Subscriptions declare `onGenerationChange: 'keep' | 'restart'`; snapshot/delta framing and resume tokens live in `packages/transport`, and `RpcMiddleware` stays transport-level only (it cannot see stream elements).

### Fast path

1. A generation is an immutable snapshot of contributions + config.
2. `resolve(op, scopeChain)` compiles a frozen plan, cached by `(generationId, opId, scopeSignature)`; the signature hashes the set of applicable contributions, so thousands of threads share a few plans.
3. A plan with only `impl` **is** the implementation: no wrapper.
4. Per call: one `Context.Reference` read + one map lookup. Measured 783 ns/call for a direct plan against a 106 ns direct Effect call, and 1228 ns for a scoped keyed plan (`node packages/kernel/bench/invoke.ts 50000`, Apple M4, Node 24.11.1): "one lookup" is the cheap part, not free.
5. No mandatory RPC, persistence or graph interpretation for local operations. Durable/distributed execution is opt-in per operation or run.

### Explainability

1. `explain(op, scope)` returns the ordered steps (phase, band, contribution, plugin, scope, what placed it), shadowed implementations and why they lost, disabled contributions and why, and config provenance.
2. At runtime each guard verdict and short-circuit records a decision on the span; the run span carries `planHash`.
3. A CLI/UI "operations browser" shows plans, like Codex's hooks browser.

### Hot reload and pinning

1. Make-before-break: build the new generation in a fresh `Scope`, validate it, swap atomically (`SubscriptionRef<Generation>`), close old scopes after in-flight work drains.
2. In-flight unary calls keep the plan they started with.
3. Subscriptions declare `keep` or `restart` (resubscribe + resync snapshot).
4. **Durable runs pin their resolved plan** (behavior). Guards are re-evaluated against the current generation, so a fixed guard reaches in-flight runs (`DECIDED` 2026-11-23).

### Effect primitives to build on

`Context.Service` + `Layer` (implementations), `Scope` (contribution lifetime), `Context.Reference` (current scope chain), `SubscriptionRef` (generation), `RcMap`/`ScopedCache` (plan cache, shared subscriptions), `LayerRef` (rebuildable plugin layers), `Graph.topo` (ordering), `Combiner`/`Reducer` (config merge), `Schema` (contracts), `Schedule` (retry), `Request`/`RequestResolver` (batching), `ExecutionPlan` (fallback chains), `Workflow.Activity` (durable steps). Do **not** use Layer override as the composition mechanism: last-wins, fixed at build time, unscoped, unexplainable.

### Contract sketch (shape only)

```ts
type Kind = 'query' | 'mutation' | 'stream' | 'subscription'
type Phase = 'admit' | 'prepare' | 'around' | 'impl' | 'finalize' | 'observe'
type Band = 'outermost' | 'policy' | 'caching' | 'resilience' | 'default' | 'transport' | 'innermost'
type Strength = 'default' | 'normal' | 'force'

interface OperationDef<I, O, E> {
  readonly id: string // "threads.list"
  readonly kind: Kind
  readonly input: Schema.Codec<I>
  readonly output: Schema.Codec<O>
  readonly error: Schema.Codec<E>
  readonly matchKey?: (input: I) => string
  readonly onGenerationChange?: 'keep' | 'restart'
}

interface ContributionMeta {
  readonly id: string // "pluginId/name"
  readonly scope: ScopeLevel
  readonly band?: Band
  readonly before?: ReadonlyArray<string>
  readonly after?: ReadonlyArray<string>
}

interface Operations {
  readonly invoke: <I, O, E>(op: OperationDef<I, O, E>, input: I) => Effect.Effect<O, E | Denied>
  readonly stream: <I, O, E>(op: OperationDef<I, O, E>, input: I) => Stream.Stream<O, E | Denied>
  readonly explain: (opId: string, scope: ScopeChain) => Effect.Effect<PlanExplanation, ResolutionError>
}
```

### External hooks (`DECIDED` 2026-11-23)

The kernel only knows typed contributions. An `external-hooks` plugin reads Claude Code / Codex style `hooks.json` and turns each shell, HTTP or MCP handler into a typed contribution: `PreToolUse`-style hooks become `admit` (decision) or `prepare` (`updatedInput`), `PostToolUse`-style hooks become `observe` or `finalize`. Users keep their existing hooks, and those hooks still get ordering, conflict errors and `explain`. Shipped: [plugins/external-hooks](../plugins/external-hooks/README.md) (command handlers; HTTP/MCP handlers not yet).

## Product consequences

1. The command palette lists callable operations; the CLI exposes them (`<cli> op run threads.create …`); agents discover them through the registry; schema-driven forms are possible.
2. Composable behaviors replace configuration booleans.
3. Configuring an operation is itself an operation (`operations.configure`), so agents can propose compositions; activation of agent-authored compositions goes through a review/approval step (see [08-security.md](08-security.md)).

## Examples

1. `threads.list` (subscription): default local query; plugins filter, sort, enrich with agent status, cache, or federate with peers. UI/CLI/SDK callers do not change.
2. `threads.create` (mutation): default validates and creates. A composition can pick an agent/model, provision a JJ workspace, attach memory, reserve compute, notify. Transactional vs compensating steps are explicit.
3. `models.invoke` (stream): quota check, routing, account pool lease, fallback chain.
4. `tools.execute`: approval, sandbox placement, audit, remote placement.
5. `tests.run`: local or sharded remote, with caching.
6. Automation: `WHEN` a GitHub issue gets `auto-fix`, `IF` budget allows, `THEN` a workflow selects an agent, creates a workspace, implements, distributes tests, requests review, opens a PR — also callable from CLI, agents, API.

## Open questions

1. `prepare` → `admit` re-run: once with a cap (proposed) or until stable.
2. Async guards on the fast path: admit timeout budget vs verdict caching.
3. Strict vs lenient resolution: strict for `impl` conflicts (proposed), lenient for dangling constraints.
4. Per-element stream mappers and backpressure limits.
5. Type safety of decorators that add context downstream (`RpcMiddleware`-style `provides`) across dynamically loaded plugins.
6. ~~Declarative composition format.~~ Decided: `notrecode.composition` v1 (see Configuration merge).
7. Whether the closed band enum turns into a new priority war; keep it closed and visible in `explain`.
