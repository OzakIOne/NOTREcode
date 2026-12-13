# CLI as the agent or CLI as the model: what the references do, and what the seats say (2026-12-07)

Owner, annotated on the lead's reply: "CLI-as-model bridge (dshfiles style): worth a proof of concept after gaps 1–9?
My pick: yes, as an off-by-default proof of concept next to the current CLI mode." Then: "yes! that seems best no?
doesnt t3code also do that? ask rephrased + replicate best + see with blind council."

Two things to settle, and one of them the owner assumed: **t3code does not do that.** t3code runs the CLI as the agent.
dshfiles runs the CLI as a model. The facts below are read from both trees, and then two seats answer a neutral version
of the question in two rounds.

## 1. The facts, with file:line

### t3code: the CLI is the agent (`~/.references/t3code`, 6c0626ae6)

1. **Claude Code through the Claude Agent SDK.** `ClaudeAdapterV2.ts:1993` calls the SDK's `query({ prompt, options })`,
   which spawns the real `claude` CLI (`spawnClaudeCodeProcess`, `:446-501`) and consumes its stream. The options handed
   to it are the SDK's, so the CLI keeps its own loop: `tools:` (`:2812`), `permissionMode:` (`:2813-2818`),
   `pathToClaudeCodeExecutable:` (`:1449`), `mcpServers` (`:2003-2030`), `allowedTools` / `disallowedTools` (`:1292-1293`).
   `permissionModeForClaudeRuntimePolicy` (`:3986-4036`) maps t3code's own policy onto Claude's modes — proof the policy
   is _translated_, not executed, by t3code.
2. **Codex through the app-server.** `CodexAdapterV2.ts:2114-2127` spawns `codex app-server` (`binaryPath = settings.binaryPath || "codex"`)
   and speaks its protocol (`:2018` `protocol: "codex.app-server"`); each turn carries `approvalPolicy` /
   `approvalsReviewer` / `sandboxPolicy` (`:870-912`, `:965-968`). The Codex process runs the loop and the tools.
3. Nothing in either adapter disables the CLI's tools or routes tool execution back through t3code. t3code supplies MCP
   servers and policy; it renders events; it does not execute the agent's tools.

### dshfiles: the CLI is the model (`~/dev/dshfiles/plugins/@dshfiles/ai-accounts/src/claude-cli.ts`)

1. The file's own header says it: "stream-json mode with DSH's own system prompt and no built-in tools. DSH's tools reach
   it through a small MCP server" (`:32-33`).
2. The spawn args (`:490-513`): `-p`, `--input-format stream-json`, `--output-format stream-json`,
   `--system-prompt-file <dir>/system.md`, **`--tools ''`** (`:502`), `--strict-mcp-config` (`:504`),
   `--mcp-config <dir>/mcp.json` (`:505-506`), `--permission-mode bypassPermissions` (`:507`), `--no-session-persistence`,
   `--setting-sources ''` (`:510`), optional `--effort`.
3. The bridge: `mcp.json` names one stdio server whose command is `process.execPath` running `MCP_BRIDGE_SOURCE` over a
   socket (`:470-482`), and a call is held until DSH ran it (`:413-414` correct a bare tool name to `mcp__dsh__<name>`).
   `--tools ''` empties the CLI's own tool set, so every tool the CLI calls is a DSH tool coming back over that bridge.

### notrecode today (`plugins/agent-runtimes`)

Per-turn CLI processes that run their own tools (`claude -p` stream-json, `codex exec --json` / app-server, OpenCode,
Copilot, Vibe, pi), with per-call approvals added through each CLI's own channel. The gap list and the CANDIDATE row are
in `agent-web-ux-r69-cliharness/docs/research/cli-runtimes-daily-driver-2026-12-07.md` (outside this workspace)
rank 12, which this note answers.

## 2. Round 1: the neutral question (no product named)

Prompt sent verbatim (`lead-tools/.tmp/r71/prompt-cli-r1.md`): a harness wants a subscription CLI to power it, either
(A) the CLI as the agent, (B) the CLI as the model only with the harness's loop and a bridge MCP server, or (C) both per
thread; compare on tools, approvals, plans, subagents, checkpoints, loop quality, prompt caching, subscription terms,
skills and hooks; name which products pick which; say what to build first.

### DeepSeek 4.1 Flash, round 1, verbatim

**A = vendor loop; B = your loop; C = per-thread switch.**

|                        | **A: CLI as agent**                                                                                          | **B: CLI as model only**                                                           | **C: mixed**                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ----------------------------------- |
| **Tools**              | CLI's built-ins + your MCP tools; you render, not own execution.                                             | Built-ins disabled; your loop executes every tool via bridge MCP.                  | Per-thread: vendor tools or yours.  |
| **Approvals**          | Vendor permission UI/logic; you can render/observe, not authoritatively enforce.                             | Yours entirely; best for custom approval policy.                                   | Two approval models to normalize.   |
| **Plans**              | Vendor plan/todo mode; you can display events.                                                               | Your state machine; no native plan mode.                                           | Native in A, custom in B.           |
| **Subagents**          | Vendor-native; opaque, hard to control.                                                                      | None unless you implement them.                                                    | Mixed semantics.                    |
| **Checkpoints/rewind** | Vendor checkpoints if offered; you can't unify easily.                                                       | You own git/snapshots/replay.                                                      | Two checkpoint systems.             |
| **Loop quality**       | Best: vendor-tuned compaction, retries, context.                                                             | Your job; usually worse initially.                                                 | A quality for A threads, risk in B. |
| **Prompt caching**     | Good: vendor loop preserves prefixes.                                                                        | Harder: long-lived process + stable prefix needed; tool results often break cache. | Mixed.                              |
| **Subscription ToS**   | Usually not a loophole: consumer subscriptions are individual-use; embedding/reselling is likely prohibited. | Same problem, arguably worse because you bypass safeguards.                        | Same.                               |
| **Skills/hooks**       | Vendor-native; you can configure but not own.                                                                | You implement; vendor hooks/skills mostly don't run.                               | Mixed.                              |

**Who picks what (from architecture/docs, not execution):**

- **t3code**: A — it wraps/launches Claude Code/Codex-style CLIs and renders their sessions.
- **dshfiles/Cordis**: B — own loop, disabled built-ins, bridge-MCP shape.
- **Zed**: A — external agents via ACP; Zed is the UI/client.
- **Cline**: B-spirit — own loop/tools/approvals; when it uses a CLI provider it is model-only.
- **Continue**: B when using a Claude Code-style provider; otherwise an ordinary own-loop client.
- **OpenCode**: neither exactly — own loop and tools, provider/OAuth auth; not CLI-as-agent. Treat as B-spirit.
- **Claude Agent SDK**: A — exposes the Claude Code loop, MCP tools, hooks.
- **GitHub Copilot CLI embedding**: A — CLI runs its loop; embed/programmatic/ACP use renders it.

**Build first:** **A**, but as a thin adapter: ACP/SDK/CLI event stream + MCP bridge for your tools + renderer. You get subscription auth, vendor loop quality, compaction, subagents, and caching immediately. Add **B behind a per-thread flag** only for workflows where approvals, deterministic checkpoints, or tool execution must be authoritative. **C** is the product shape, not the first implementation.

**Change your mind and build B first if:** the vendor documents headless/tools-disabled embedding as permitted; your approvals must be enforced server-side; you need replayable checkpoints across every tool; or MCP-bridge latency/cache breakage makes A unusable. **Do not** assume B fixes ToS: if users bring consumer subscriptions into your hosted product, that is still the vendor's terms problem, not an architecture problem.

### Mistral Vibe, round 1, verbatim

**Verdict first:** A is the only architecture that is both cheap and defensible today; B is a compression layer over an unsupported interface; C doubles the surfaces you must keep in sync.

|                          | A: CLI is the agent                                                                                                                    | B: CLI is a model                                                                                                                                                          | C: per-thread mode                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Tools**                | Vendor's built-ins + your MCP servers; you accept MCP's coarse JSON-schema granularity                                                 | You own the registry and execution (patches, commands), so full control of schemas, parallelism, truncation — but you parse an internal tool-call format                   | Two tool semantics; every tool needs an adapter pair           |
| **Approvals**            | Vendor owns the prompt (`canUseTool`, permission modes, `PreToolUse`); you intercept and render, you don't define policy               | Yours entirely — but the bridge MCP adds a second surface: the CLI asks _you_ for permission to call your own tool                                                         | Policy lives in two places; hardest to audit                   |
| **Plans**                | You get plan mode / todo events free; you render, never reimplement                                                                    | Only whatever prose the model emits; you build planning                                                                                                                    | Plan mode exists in one mode only → inconsistent UX            |
| **Subagents**            | Free, vendor-managed, but event nesting is often flattened                                                                             | Task tool is disabled, so subagents become your own N-process fan-out (arguably better)                                                                                    | Two fan-out mechanisms                                         |
| **Checkpoints / rewind** | Vendor mutates the worktree; rewind is vendor-mediated and can clobber your state                                                      | You apply every patch, so snapshot/rewind is real and trivial                                                                                                              | Worktree ownership flips per mode — the main corruption source |
| **Loop quality**         | Vendor's tuning: compaction, cache-aligned message layout, error recovery, parallel batching                                           | You re-derive all of it against a model trained on the CLI's tool format; expect a measurable long-session drop                                                            | Two quality tiers; users blame you for the worse               |
| **Prompt caching**       | Good, _if_ your system prompt and MCP tool list are byte-stable — churn them and you miss cache every turn                             | You control ordering in theory, but the CLI re-serializes your turn into its own prompt with its own bookkeeping; you cannot guarantee a stable prefix. Biggest hidden tax | Mixed, and hardest to reason about                             |
| **Subscription ToU**     | Closest to intended use (headless/SDK use is explicitly supported); risk starts if you route _other people's_ traffic through one seat | The "reselling / API substitution" pattern providers prohibit and fingerprint for. Also unsupported and broken by every release                                            | Inherits B's risk; must be off by default                      |
| **Skills & hooks**       | Vendor discovers `SKILL.md`, runs lifecycle hooks in-process — extension without ownership                                             | Nothing inside the CLI; you reimplement skills as prompt injection and hooks as pre/post wrappers                                                                          | Skill catalogs diverge; "skill" means two things per thread    |

**Who does what.** A: **Zed** (ACP external agents — Claude Code, Gemini CLI run as agents, Zed is UI+client), the **Claude Agent SDK** (the CLI's loop packaged: `query()`, in-process MCP, hooks, subagents — so A-as-library), **OpenCode** (it _is_ the CLI; `opencode serve` gives a programmatic surface), **Copilot CLI** (non-interactive JSON streaming), **t3code** (spawns Claude Code/Codex, renders events — I know from its README/demo, not a source dive, so medium confidence). **Cline** and **Continue** are B-_shaped_ — harness-owned loop, own tools — but sourced from provider APIs, not a subscription CLI; they'd need B to use one. **dshfiles/Cordis** I can't verify; from its shape it looks like A over `claude -p --output-format stream-json`. Frankly, **pure B barely ships**: it exists as community proxies that wrap `claude -p` into OpenAI-compatible endpoints — unsupported and terms-risky. That absence is itself the evidence: vendors deliberately don't expose tools-off mode.

**Build A first**, over a stable JSON event stream, with three things that are yours regardless of mode: an MCP server for your tools, an approval relay (permission hook → your UI → decision), and your own thread/session model so a later mode switch isn't a rewrite. Loop quality and caching come free; the ToU risk is lowest.

**Change my mind if:** you need deterministic or multi-tenant sandboxed execution; you need real rewind and worktree ownership; your tools exceed MCP (streaming binaries, per-field approvals); your cache-miss rate in A stays high because your schemas churn; or the vendor ships a supported model-only mode — that single release would make B safe and cheap, and it's the thing I'd actually watch for.

### Codex, round 1: no answer

Asked, and did not answer: the signed-in Codex account hit its usage limit on the round-2 prompt that day
(`codex exec`: "You've hit your usage limit … try again at 1:58 PM"). Round 1 of this task went to Flash and Mistral Vibe.

## 3. Round 2: the critique of the bridge recommendation

Prompt sent verbatim (`lead-tools/.tmp/r71/prompt-cli-r2.md`): the harness already ships CLI-as-agent with per-call
approvals; the recommendation is a second, off-by-default "CLI as the model" mode (`claude -p --tools '' --strict-mcp-config
--mcp-config <bridge>`), Claude first, behind a setting, then Codex. Questions: what breaks first, is "off by default,
second mode" the right shape, what is the bridge bad at and why, do subscription terms differ, and what is the cheapest
one-week test.

### DeepSeek 4.1 Flash, round 2, verbatim

1. **First break: a held MCP call outlives Claude Code's MCP timeout.** Concrete case: the bridge holds `run_tests` or an approval-gated `edit_file`; the human takes longer than the CLI's MCP request timeout. Claude Code returns a tool error and may retry; the harness later completes/approves the original call to a dead waiter. Result: duplicate edits/commands. Agent mode avoids this because the CLI owns the tool/approval lifecycle. Also, in `-p` the bridge MCP tool must be pre-allowed or the first call is denied before the harness sees it.

2. **Wrong shape.** `claude -p` is not a raw model endpoint; it is still an agent loop. `--tools ''` plus a bridge does not give the harness the plan—it gives Claude a different toolset and still lets Claude decide when to call. One mode should win per CLI. Cut the second loop and the "for free" parity claims; expose harness tools as ordinary MCP tools to agent mode. If you keep an experiment, cut Codex/OpenCode and cut subagents/checkpoints from scope.

3. **Interrupt/resume is the bridge's worst; compaction second.** The hold state lives in the MCP server process, not the CLI transcript. Interrupt kills the CLI/bridge; `--resume` restores CLI messages and replays the tool call, rerunning side effects. Compaction: Claude Code auto-summarizes its transcript while the harness keeps canonical rows/checkpoints; after compaction/resume the histories diverge and held call/result pairs can be dropped. Subagents are not "free": `--tools ''` removes Task; re-enabling it creates a second loop whose MCP calls do not share session/lease routing. Prompt caching is fine if the same process and stable tool schemas; cost accounting is fine if CLI usage is emitted.

4. **Terms:** I know subscription terms govern Claude Code access and prohibit credential sharing/resale. I do not know any term distinguishing built-in tools from MCP tools. I do not know whether using a subscription-backed CLI as the model backend for another agent product is permitted; leasing accounts to multiple users is the obvious risk, not the mode.

5. **Cheapest kill test:** one engineer, three days, Claude only, one repo, one long tool and one approval gate, 30 scripted tasks. Kill on any duplicate side effect or orphaned call; kill if fewer than 27/30 complete without manual recovery. Prove only if ≥29/30 and p95 latency overhead <25% vs agent mode.

### Mistral Vibe, round 2, verbatim

**1. What breaks first: approvals.** `claude -p` has no interactive permission channel — a call outside the allowlist is denied or errors instead of prompting, so the first task that writes outside the allowlist fails where agent mode asked. The Claude-only workaround (`--permission-prompt-tool`) routes the approval back through MCP, i.e. through the same bridge: the bridge holds the tool call while the CLI blocks awaiting an approval the bridge must answer. Single-threaded bridge, instant deadlock. Second break: nothing in MCP carries an idempotency key, so `--resume` replays the last assistant message and re-issues the held call — `git push` or a bash command runs twice.

**2. One mode wins — and the recommendation fuses two separable changes.** A bridge MCP server (useful) and `--tools ''` plus a harness-owned loop (harmful). Ship the bridge _into agent mode_; keep the CLI's loop. Cut tools-off, loop ownership, the Codex/OpenCode parity promise, and the second approval path.

The premise is wrong: `claude -p` is not a model. It runs a whole agentic loop to exit, so the harness never gets a turn boundary to plan, checkpoint or steer at. `--max-turns 1` is the only interposition, and it re-pays the cache prefix per restart. You are buying "CLI as tool executor." Every listed benefit is either already yours in agent mode or not obtained.

**3. Worst: prompt caching.** The cache key is tools → system → messages; tool definitions are the first cached block, and they are now serialized by the CLI from your MCP schema. Any dynamic tool list (scoped tools, flags, per-session registries) invalidates the prefix, so `cache_creation` (1.25×) replaces `cache_read` (0.1×) on every model call inside the loop. You also cannot set the system prompt (`--append-system-prompt` only) or place breakpoints.

Then: interrupt/resume — held calls are live socket state, no durable queue, kill loses them. Compaction — the CLI auto-compacts; you never see the resulting history, so your store diverges. Images/PDFs — PDF isn't an MCP content type and `--tools ''` removes Read, so you own rasterization. Subagents — workable, but each spawns another `claude -p`, no shared cache, and long-held calls hit CLI-side MCP timeouts. Cost accounting — survives per process via stream-json, dies per row.

**4.** I know of no clause distinguishing interactive from `-p`; same binary, same OAuth credential, `-p` is a documented scripting surface. So mode probably isn't the variable — account leasing across users and unattended multi-tenancy are, and that exposure exists today. I don't know Anthropic's enforcement posture, OpenAI's Codex equivalent, or — largest — whether pointedly driving OpenCode with a subscription token is allowed; I believe Pro/Max OAuth in third-party clients is prohibited, a live risk in agent mode already.

**5.** Bridge five tools (read, edit, bash, one approval, one subagent), 30 real tasks per mode. Deciding number: cache_read share of input tokens. Below ~70%, or cost per task ≥1.5× agent mode, kill it.

### Codex, round 2: no answer

Same usage limit. Recorded here so nobody reads this as a three-seat round 2.

## 4. What the answers say, then the recommendation

Where the two seats agree, twice and independently:

1. **The question is a false pair.** `claude -p` is not a model endpoint: it is the agent loop with a different tool set.
   So "CLI as the model" is not "the CLI as a text model", it is "the CLI as a tool-executor the harness feeds", and the
   harness never gets the turn boundaries it wanted (Vibe §2, Flash §2: "one mode should win per CLI").
2. **The genuinely useful half is the bridge, not the loop.** Both say to take the MCP bridge into agent mode: the tools
   the CLI sees become the harness's own tools, executed by the harness, while the CLI keeps its loop, caching, compaction
   and subagents. Flash round 1 already had the pieces ("an MCP server for your tools, an approval relay, your own
   thread/session model").
3. **Caching is the tax nobody budgeted.** Tool definitions are the first cached block; a dynamic tool list re-pays the
   prefix at 1.25× on every model call instead of reading it at 0.1× (Vibe §3). Vibe's deciding number: a `cache_read`
   share below ~70 % of input tokens kills the mode.
4. **Interrupt, resume and approvals break on held calls, not on tools.** A held call is live socket state; `--resume`
   replays the assistant message and re-issues the held call with no idempotency key, so a side effect runs twice (Vibe
   §1, Flash §1); and an approval answered through the same single-threaded bridge can deadlock (Vibe §1).
5. **Neither seat found a terms-of-use difference between the modes.** Both locate the real risk elsewhere: leasing one
   subscription across several people, or driving a CLI from another product, is the exposure, and it exists in agent
   mode already (golden rule 7 is about _using_ the official CLI, which both modes do).
6. **Both keep agent mode the default.** Flash: "build A first, B behind a flag only where approvals, checkpoints or tool
   execution must be authoritative". Vibe: "ship the bridge into agent mode; cut tools-off".

Against the owner's assumption: **t3code does not do the bridge.** It is the strongest CLI-as-agent implementation here
(Claude Agent SDK `query()` at `ClaudeAdapterV2.ts:1993`, Codex `app-server` at `CodexAdapterV2.ts:2114-2127`), and
dshfiles is the only bridge in the references (`claude-cli.ts:490-513`, `--tools ''` at `:502`). Vibe guessed dshfiles was
A from its shape and was wrong; the source is unambiguous.

**Recommendation: `CANDIDATE`, narrowed.** Keep CLI-as-agent the default and do not build a second loop as a product. Do
these in order:

1. **Ship the bridge's good half into agent mode** (this is what the runtime gaps already point at): every harness tool
   reaches a CLI agent through `notre mcp serve` — already true for Claude Code and Codex, and rank 1/2/5 of the daily-driver
   note fixed the scope and the executable. This is inexpensive and needs no mode.
2. **A PoC of the full bridge only behind a setting**, Claude Code first, with Vibe's kill test and Flash's floor: 30
   scripted tasks per mode on one repo with one long tool and one approval gate; kill on any duplicate side effect or
   orphaned call, kill if fewer than 27/30 complete without manual recovery, kill below a 70 % `cache_read` share or at
   ≥1.5× cost per task; prove at ≥29/30 and under 25 % p95 latency overhead.
3. **Do not promise Codex or OpenCode parity** (Flash §2: cut them from the experiment) and do not put subagents or
   checkpoints in the bridge's scope: both seats name them as the parts that do not survive.
4. **Record the terms answer as unknown, not as settled.** Neither seat could name a clause that separates the modes; the
   owner-facing risk is multi-tenant leasing, which is a separate decision (golden rule 7, `plans/09`).

What would flip it to `PREFERRED`: a vendor shipping a documented, supported model-only mode, or a measured PoC that
passes the kill test above. What would drop it: a `cache_read` share under 70 % on the first run, which both seats expect.

## Decision row

Recorded in [plans/work/agent-profiles-and-evals.md](../plans/work/agent-profiles-and-evals.md) §7 (`CANDIDATE`), the
plan whose §3 already owns the runtimes. It restates and narrows rank 12 of the daily-driver note.
