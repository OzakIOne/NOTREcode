# Small CLI core, plugins from the profile: research (2026-12-06)

Owner, 2026-12-06: "we really have to think about how to split apps/cli so that it doesn't statically install every
plugin and rather just loads stuff from someone's profile/config." Plan: [plans/work/composition-from-profiles.md](../plans/work/composition-from-profiles.md#102-the-cli-core-split) (§10.2 absorbed the CLI core split).

## How others ship a small core and load plugins from user config

Sources read 2026-12-06. Local source: `~/.references/opencode` at `8fbc3def1` (2026-12-05). Web: the URLs in the table.
Not available locally: VS Code, lazy.nvim, Obsidian, Zed, Raycast, Deno sources (official docs only).

| Product                         | How it delivers the outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Verdict        | Why                                                                                                                                                                                                                                                                                                                                                                                                                           | Where it lands                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| VS Code extensions              | Manifest (`package.json` `contributes`, `activationEvents`, `engines.vscode`) is read without loading code; extensions install into `~/.vscode/extensions/<id>-<version>`; the `vscode` module is provided by the host, never bundled by an extension. Built-in extensions ship inside the app. ([extension manifest](https://code.visualstudio.com/api/references/extension-manifest), [activation events](https://code.visualstudio.com/api/references/activation-events)) | adapt          | We already have this split: a plugin's `contracts` subpath and the generated CLI manifest answer help and dispatch without loading the plugin (composition.md "What a boot reads"). Adapt the host-provided module: our plugin-API shim (`packages/plugin-host/src/plugin-api.ts`, `globalThis.__notrecodePluginApi`) is the `vscode` module. Reject shipping built-ins inside the binary as the only option (that is today). | core split C3 (packs build against the host modules), C1 (help from manifests) |
| lazy.nvim                       | A Lua spec names each plugin by source (`owner/repo`), optional `version`/`commit`; `lazy-lock.json` pins exact commits; `install.missing = true` installs missing plugins on startup; lazy triggers (`cmd`, `event`, `ft`). ([configuration](https://lazy.folke.io/configuration); startup installs rewrite the lock: [issue 1279](https://github.com/folke/lazy.nvim/issues/1279))                                                                                         | adapt          | Spec + lock + per-command lazy load is our target. Reject installing at startup unprompted: a boot must never do network work (golden rule 10) and lazy.nvim's own rewrite-the-lock bug shows the risk.                                                                                                                                                                                                                       | C2 (profile names source+range, lock pins), C4 (load by command closure)       |
| Obsidian                        | `.obsidian/community-plugins.json` is the enabled list; each plugin is `main.js` + `manifest.json` (+ `styles.css`) in `.obsidian/plugins/<id>/`; the `obsidian` module is provided by the app. ([local install guide](https://obsidianmate.com/article/how-to-install-local-plugins-obsidian), [bulk install thread](https://forum.obsidian.md/t/how-can-i-install-plugins-in-bulk/71151))                                                                                  | adapt          | One prebuilt file per plugin against a host-provided API is exactly what a built-in pack should be (no per-plugin `node_modules` resolution at boot). Reject vault-local copies: our store is content-addressed and shared.                                                                                                                                                                                                   | C3 pack format                                                                 |
| Zed extensions                  | Extensions are downloaded on demand into `~/.local/share/zed/extensions` (Linux) / `%LOCALAPPDATA%\Zed\extensions`; code runs as Wasm against a WIT interface; dev extensions install from a directory. ([installing](https://zed.dev/docs/extensions/installing-extensions), [developing](https://zed.dev/docs/extensions/developing-extensions), [Zed decoded](https://zed.dev/blog/zed-decoded-extensions))                                                               | adapt / reject | Adapt the install-from-directory dev path (our `workspace:` source). Reject Wasm as the plugin ABI: plugins are TypeScript on Effect, and the language host already covers other languages.                                                                                                                                                                                                                                   | C6 dev story                                                                   |
| Raycast                         | Store-reviewed extensions, installed by the app on click, auto-updated; a core set ships with the app.                                                                                                                                                                                                                                                                                                                                                                       | reject         | A review gate does not fit a self-hosted, offline tool; the catalog (marketplace D7/D12) already covers discovery and optional signatures.                                                                                                                                                                                                                                                                                    | —                                                                              |
| opencode (`8fbc3def1`)          | Config `plugin: ["name@version", …]` (`packages/core/src/config/plugin/source.ts:117-122`, `-name` removes); each package is installed by `@npmcli/arborist` into `<cache>/npm/<key>` under a file lock with a staging dir (`packages/util/src/npm.ts:180,248-312`); a daily check updates package plugins (`packages/core/src/plugin/update.ts:9`); built-ins are `source: { type: "builtin" }` compiled in (`packages/core/src/plugin/internal.ts:300`).                   | adapt          | Same shape as our installed-plugin store (`plugins.lock.json`, content trees, `npm pack`). Adapt the staging + lock + atomic switch; reject installing at config-load time inside a boot and the silent daily auto-update (golden rule 17: an update is a visible, revertible change).                                                                                                                                        | C2, C5                                                                         |
| Deno                            | npm/jsr specifiers are fetched on first use into a global cache; `deno.lock` records exact versions and integrity; `--frozen` fails instead of changing the lock; `--cached-only` runs offline. ([lockfile](https://docs.deno.com/examples/dependency_lockfile_tutorial/), [integrity](https://docs.deno.com/runtime/manual/basics/modules/integrity_checking/))                                                                                                             | adopt (modes)  | Copy the frozen and cache-only modes: a boot is always "cached-only"; `notre plugins sync --frozen` is CI's install. Reject fetch-on-first-import: a command never blocks on the network.                                                                                                                                                                                                                                     | C5                                                                             |
| Vite / Rollup plugin resolution | Plugins are ordinary packages the config imports; resolution is Node's, from the project's `node_modules`; in a monorepo `workspace:` links resolve to source.                                                                                                                                                                                                                                                                                                               | adopt (dev)    | The dev checkout keeps resolving every first-party plugin from `workspace:*` links and source; no pack, no publish.                                                                                                                                                                                                                                                                                                           | C6                                                                             |
| Bun single-file binaries        | `bun build --compile` embeds the bundle in `$bunfs`; a dynamic `import()` of an absolute path on disk still works (measured below); `node-pty` does not work under Bun ([oven-sh/bun#25822](https://github.com/oven-sh/bun/issues/25822), [#41414](https://github.com/oven-sh/bun/issues/41414)); Bun ≥ 1.3.5 has a native PTY, `Bun.spawn({ terminal })` / `Bun.Terminal` ([reference](https://bun.com/reference/bun/Terminal), [v1.3.5](https://bun.com/blog/bun-v1.3.5)). | adopt          | Release binaries open terminals through `Bun.Terminal`, no native file; the Node bundle keeps `@lydell/node-pty`.                                                                                                                                                                                                                                                                                                             | slice 1                                                                        |

## Measured: the terminal binding in a Bun binary

Apple M4, Bun 1.4.2 (the release pins 1.4.5), `@lydell/node-pty-darwin-arm64@1.2.0-beta.18` copied to a real directory:

1. A compiled binary imports the platform package by absolute path: `spawn function` (works).
2. Node runs a pty through it: `DATA:hi-from-pty`, `EXIT 0`.
3. Bun (`bun run`, no compile) through the same files: `pid` is returned, 0 data events in 2.5 s, and the child never
   ran its command (the marker file it writes does not exist); a full spawn waits forever (killed by `timeout`, rc 124).
4. `Bun.spawn([...], { terminal: { cols: 91, rows: 33, data } })` on the same Bun: `/dev/ttys001`, `33 91`, stdin and
   stdout are ttys.

5. `plugins/processes/test/pty-runtime.system.test.ts` before the fix, the supervisor's own adapter under `bun`: the
   session's first bytes and the echo of the keys arrived, everything after them (the second size, the tty check) never
   did; the same file under `node` passed.

So shipping `@lydell/node-pty`'s platform package next to the release binary would not let it open terminals: the binding
loads and then hangs under Bun. The owner-approved outcome (release builds open terminals) needs the Bun PTY instead.

## Council, round 1 (neutral description, no notrecode design), verbatim

### GPT Sol (`codex exec -m gpt-6.2-sol`, reasoning high)

> OUGABOUGA
>
> **SHOWCASE**
>
> 1. **Copy VS Code, lazy.nvim, Deno, and Vite.** VS Code gives you declarative command metadata and activation triggers, so help and completion can list commands before loading extensions. Copy lazy.nvim’s command-triggered loading and lockfile. Copy Deno’s frozen-lock and cache-only modes for reproducible offline use. Copy Vite’s workspace-linked development workflow so monorepo edits resolve directly to source.
>
> 2. **Ship a thin core with a signed standard profile pack.** Embed the kernel, plugin loader, profile reader, and built-in `help`, `version`, `doctor`, config, and plugin-management commands. Keep those commands usable with every plugin disabled. Fetch the default profile’s pack during setup and offer it as a separate download for air-gapped installs. For Workers, generate the plugin registry and bundle from the same lockfile at deploy time. Plugins declare required capabilities, and Workers report host-only features such as PTY as unavailable.
>
> 3. **Use ranges in profiles and exact resolutions at runtime.** Name plugins by stable ID and explicit source. Allow semver ranges or pins for npm, resolve Git refs to commits, and identify tarballs by URL. Lock the full dependency graph with versions, sources, and SHA-256 digests. Verify first-party packs against the Ed25519-signed checksum manifest. Third-party sources require explicit trust. A digest proves byte identity, while a signature authenticates the publisher.
>
> 4. **Install on setup, enable, or update. Load on first use.** Stage the selected profile’s full dependency closure in the existing home-directory content-addressed store. Verify it before atomically switching the active lockfile and command index. Keep the previous generation available for recovery. Dispatch from the local index and import only the requested command’s implementation. Startup and first invocation work offline once setup succeeds.
>
> 5. **Ship the PTY addon as a signed platform pack.** Keep the core executable single-file. The terminal pack carries the matching `.node` and executable helper for each supported OS, architecture, and ABI. Install both to real paths in the verified store, preserve helper execute permissions, and load by absolute path. Test the actual binding from a compiled Bun release. If it cannot load there, ship a standalone PTY helper behind the same terminal interface.
>
> 6. **Start with one optional TypeScript CLI plugin.** Remove its static CLI dependency and run the same command from workspace source and an installed pack. Prove disabled boot, offline first invocation, and recovery after an interrupted install. Measure the compiled CLI against the **<50 ms warm / <200 ms cold** budgets. Ranked risks:
>
>    1. Compiled Bun loading external modules and the actual PTY binding.
>    2. Worker capability gaps and deploy-time bundling parity.
>    3. Startup costs from metadata reads or eager imports.
>    4. Partial installs and trust failures.
>
>    **Thin core: 9/10.** The distribution already has a content-addressed store and lockfile. Compiled Bun loading and startup timings remain unverified.

### DeepSeek Flash (`opencode run -m opencode/deepseek-v4.1-flash-free`)

> OUGABOUGA
>
> **1. Who to copy**
>
> 1. VS Code: manifest declares `engines`, `activationEvents`, `contributes` (commands, config, slots) — core reads contributions without loading code. Copy exactly.
> 2. lazy.nvim: tiny declarative spec, lazy triggers (event/cmd/filetype), `lazy-lock.json` exact pins. Copy spec + triggers + lock.
> 3. pnpm/Deno: content-addressed store, per-artifact sha256 lock, `--frozen`/offline reader, one global cache.
> 4. Terraform: install on init from registry, lockfile holds hashes + signed checksums.
> 5. Obsidian: enable-list is user data, plugin dirs versioned, downgrade = keep old dir.
> 6. opencode/Vite: resolution at config load from installed dirs, dynamic import, no registry needed. "Resolve" ≠ "install".
> 7. Reject Raycast-style review gate (slow) and Zed wasm host (later, for isolation).
>
> **2. Core**
> Kernel only: operation registry, Schema config, resolver/loader, contribution merge, CLI parser, transports, tracing, store installer, Ed25519 verify, storage interface. Zero domain.
> **Thin binary, fat distribution**: bootstrap (config, store, loader, help) static; the standard set as one signed tarball _beside_ the binary, extracted on first run from local disk. Not 120 packages compiled in; not network-only first run.
>
> **3. Naming**
> Profile = source + range: `{ source: "npm", range: "^2" }`, `git+https://…#tag`, `file:../x` for dev. Lock = exact version, resolved URL, sha256, signer key id. Two locks: home profile lock, repo project lock (committed). Verify signature over tarball digest at install, record it. Dev `file:` overrides lock, marked `dev:` so drift is visible. Never resolve a range twice.
>
> **4. When/where**
> Boot resolves from lock only — no network, no dir walk. Compile profile+lock into one `load-plan.json` cache keyed by content hash: warm boot = one file read + N `import()` of already-present chunks (<50 ms).
> Install: first run = untar bundled standard set into store (local). Later = on `plugins add`, on first command that _declares_ the plugin, or background prefetch. Never silently mid-command.
> Store: `$NOTRECODE_HOME/store/<sha256>/`, `plugins/<id>/<version>` links.
> Offline: `--frozen` reads CAS only; missing artifact → typed error naming the one command that fixes it.
> Workers: same plugin code, static import manifest generated at build (no runtime store). One loader interface, three resolution backends.
>
> **5. pty**
> Do not embed. Ship pty as a platform-gated plugin dep (`os`/`cpu` in manifest) installed into CAS by the normal installer; terminal plugin `dlopen`s it from there. Fallback: pipe mode (no resize/raw). Sidecar `.node` next to binary only if terminal must be default-set; avoid dlopen from writable dirs under macOS hardened runtime.
>
> **6. First slice**
>
> 1. Manifest + lock + load-plan; core statically loads bootstrap only.
> 2. Standard-set tarball; every other plugin dynamic.
> 3. Migrate one optional plugin (terminal) fully: add/enable/disable/offline/rollback.
> 4. Boot matrix test: disable each plugin, boot stays usable.
>
> Risks, ranked: kernel deps leaking into plugins; plugin↔kernel API skew; cold-start resolution/import cost; native + signing per platform; third-party code in-process trust; dev-loop breakage; CAS/upgrade corruption.
>
> Score: **8/10**. Necessary for Workers and the plugin claim; costs are the 50 ms budget and supply-chain trust, and it does not solve pty.

Claude Opus: not run as a separate seat (this agent is Opus 5.5 and wrote the draft; the brief named Sol + Flash).

## Council, round 2 (review of the CLI core split plan and this doc), verbatim (absolute checkout paths rewritten as repo-relative links)

### GPT Sol

> OUGABOUGA
>
> **SHOWCASE**
>
> 1. **High — S3/C3, S9.** `timestamps` and one Effect instance leave the cross-plugin ABI unproven. Add a pilot with two independently packaged plugins sharing a real contract. Prove Schema and service identity, reject incompatible packs before activation, and exercise the same locked pair through the Worker forge.
> 2. **High — S2/S4/C4–C5.** Define what switches atomically. Commit the resolved dependency closure, lock and command index as one generation. Key the derived plan by effective profile and host compatibility too. Test concurrent syncs, interruption after staging, and rollback to a bootable generation.
> 3. **High — S1/C1/C7.** The current 12-package `core` includes agent-loop, processes, federation and TUI. Define the bootstrap allowlist and enforce its transitive import boundary. Keep command metadata so a known missing command can suggest `plugins sync` while a typo gets a suggestion; the current core list is `packages/runtime/distribution.json:125`
> 4. **Medium — S5/S11/C6.** The `notre assist` one-liner downloads only the executable. Give it a path to the matching signed pack and test the recipient flow from a clean home before switching the release default; the launcher is `plugins/assist/src/invite.ts:129`
>
> **Slice 1 — Yes, S8/C0.** Use Bun’s PTY behind the existing adapter, keep Node on `node-pty`, and keep the release asset list. The probe imported the addon in a compiled binary, but reproduced the spawn hang in `bun run` on 1.4.2. Require a bounded, failing-first test through `processes start --terminal` in the actual 1.4.5 release build on macOS and Linux, from a scratch home without the addon. Prove real TTY, input/output, resize, final output before exit, exit status, and hangup cleanup of child processes. Run the existing Node terminal test too. [Probe](#measured-the-terminal-binding-in-a-bun-binary) · [Bun Terminal API](https://bun.com/reference/bun/Terminal)
>
> **S11 — Thin binary plus signed standard pack beside it.** Default installer fetches the matching pair. Explicit setup installs from the local pack, including offline. Keep `--core-only`.
>
> **Score — 8/10.** C0 is ready for approval. The split needs stronger proof of the ABI, atomic activation and clean-install flows.
>
> Read-only review. Runtime behavior remains unverified in this round.

### DeepSeek Flash

> OUGABOUGA. Read plan + research first.
> OUGABOUGA.
>
> **SHOWCASE**
>
> 1. ⚠ High — S3/C3: no decision on **core↔pack version skew**. A pack built against contract subpaths outlives a binary upgrade; old pack imports a changed module → silent wrong behaviour. Needs `apiVersion` in the pack manifest + typed refusal, not just signature integrity.
> 2. ⚠ High — C1: core-only boot is proven on a **forged distribution**, while S7 keeps the shipped Node bundle fat through C6. The real compiled binary is never tested core-only — golden rule 9 gap.
> 3. ⚠ Medium — C1 covers CLI only. Thin core must degrade the same way on MCP tools, web palette and TUI (rules 3/11), else "every channel" breaks quietly.
> 4. ⚠ Medium — S2 scopes profiles to the home profile only. No project/thread plugin selection, so the load plan is single-keyed; contradicts "configurable per project/thread".
> 5. ⚠ Medium — S8 is falsely OPEN. Shipping node-pty beside the binary is _measured broken_ (research "Measured" §3), not a live alternative. It blocks C0 on a non-choice.
> 6. ⚠ Low — S1's core list vs `distribution.json` `core` 12 is ambiguous (`storage-sqlite` counted?); S3 "small native packs per target" loses its only consumer once S8 lands (pty); S12 baseline unmeasured; third-party in-process trust never recorded as DECIDED/REJECTED.
>
> 7. **Yes.** C0 is smallest, sits behind one adapter (`pty.ts`), fixes a real shipped-artifact bug, kills a dead end, touches no asset or loader design. It is not the thesis proof — do not let it become the centrepiece. Its test must prove, in a **compiled binary**: bytes arrive and the child actually runs (marker file); exit code; stdin write _and_ post-spawn resize reach the child (the probe only proved spawn-time 91×33); hangUp leaves no zombie; env/cwd/TERM; old-Bun gives `PtyUnavailable`, not a hang; and Node still selects node-pty (parallel case). Hard timeout so a hang fails instead of blocking CI.
>
> 8. **Beside it.** The installer is already online, so "fetch at setup" adds a second hop and a partial state for zero gain. Fat binary rebuilds today's 119-packages-in-every-artifact cost. One release → one signature, atomic, offline right after install, air-gap = copy two files.
>
> 9. **7.5/10** — strong structure, tags and proofs; docked for skew, compiled-binary proof, channel degradation.
>
> **FEEDBACK NEEDED**
>
> 1. Want C1 extended to the compiled core-only binary, or keep that proof in C6 only?
