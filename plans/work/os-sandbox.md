---
work: plan
id: ap48bp8b
workstream: rcjhw814
short: Sandbox
audience: internal
---

# OS sandbox for agent shell commands (VISION 13.8)

Status: `DECIDED` for the contract and the Linux implementation; `CANDIDATE` for the macOS and Windows mechanisms.

`shell.run` currently spawns whatever the model wrote, with the workspace as `cwd` and no further confinement: the
process can read the whole disk, write anywhere the user can and open any socket. This plan adds one OS-level sandbox
around that spawn, configurable, off by default, and provable on Linux.

## The contract

A sandboxed `shell.run` promises exactly this, and nothing it cannot keep is silently dropped.

1. **Filesystem view.** `/` is bound read-only, the workspace root is bound read-write at its own path, each
   `allowWrite` path is bound read-write, `/tmp` is a private tmpfs, `/dev` and `/proc` are fresh mounts of the
   sandbox's own namespaces. A write outside those paths fails with `EROFS`, and the output carries the next step.
2. **Network.** Denied by default: a private network namespace with a downed loopback and no route out.
   `network: true` keeps the host's network stack. This is all-or-nothing on purpose (a namespace has no host
   allow list); per-host allow lists stay VISION 13.9. On Linux local (`AF_UNIX`) sockets are closed with and without
   the network: a read-only disk does not stop a connection to a socket on it, and the service behind it (Docker, the
   system and desktop bus, the Nix daemon) writes for whoever asks. A `socketpair`, a pipe and an internet socket stay.
3. **Environment.** Unchanged. The shell still gets the environment `shell.environment` reports, minus secrets, so a
   sandboxed command behaves as the same command does in the user's terminal.
4. **Processes and namespaces.** Own PID, IPC and UTS namespaces, `--die-with-parent`, `--new-session`. A command
   cannot signal or see a process outside the sandbox, and its process group still dies with the job (the existing
   timeout and `shell.kill` keep working because `bwrap` is in the group of the shell they stop).
5. **Resource caps.** `RLIMIT_AS` (`memoryMb`), `RLIMIT_FSIZE` (`fileSizeMb`), `RLIMIT_NOFILE` (`openFiles`) and
   `RLIMIT_NPROC` (`processes`) applied through `prlimit` inside the sandbox. No cap by default: `RLIMIT_AS` also
   bounds virtual address space, which Node and the JVM reserve far beyond their real use, and `RLIMIT_NPROC` counts
   the whole uid. A default cap is a measurement, not a guess, so there is none yet.

Caps are kernel-enforced limits, not a cgroup: an OOM inside `RLIMIT_AS` surfaces as a failed allocation
(`ENOMEM`) rather than a `SIGKILL`, and there is no memory accounting to report afterwards. A cgroup v2 scope
(`systemd-run --user --scope -p MemoryMax=…`) is the better mechanism; it is the optional `memoryCgroupMb` cap, which
needs a reachable user manager and refuses without one, and `memoryMb` stays `RLIMIT_AS`.

## The seam

One contribution, `contribute(shellRun)`, from `plugins/tools-core/src/sandbox.ts`, with no change to the spawn path:

1. `prepare` (`name: 'sandbox'`): resolves the root through the same resolver the shell uses, then rewrites the
   input's `command` to `<bwrap> … -- /bin/sh -c <command>`. This is the whole mechanism, so a third party replaces
   it with its own `prepare` at a stronger band (`policy`) instead of forking the tools.
2. `finalize` (`name: 'sandbox-hint'`): when a command exits non-zero with `EROFS`/`Read-only file system` in
   stderr, appends one line naming `allowWrite`, so a refusal always carries its recovery path.
3. Refusals are `ShellFailure` (the operation's existing error, with a `hint`): the command does not run at all.

Options (`SandboxOptions`, `plugins.builtin.tools.config.sandbox`, decoded by the `tools` builtin entry):
`mode` (`off` | `enforce`, default `off`), `network` (default `false`), `allowWrite` (default `[]`), `memoryMb`,
`fileSizeMb`, `openFiles`, `processes` (all unset by default), `memoryCgroupMb` (unset by default; Linux only, through
`systemd-run --user`), `bwrap` (binary; discovered by default). Per project,
`.notrecode/config.json` replaces the installation's whole `tools.config` (`mergeConfig` rule 2,
`packages/runtime/test/config.test.ts`), so a repository can turn the sandbox on or off for itself.

Off by default (writing-plugins rule 1): the contribution is not built at all while `mode` is `off`, so an
unsandboxed call costs nothing and behaves exactly as before. `enforce` is the only way to get a sandbox, and it is
the only mode that can refuse: there is no fallback path back to an unsandboxed run.

## What fails, and what it says

1. **No mechanism.** `mode: enforce` with no working `bwrap` refuses every command:
   `shell.run is configured to run inside the OS sandbox (mode: enforce) but the bubblewrap binary /usr/bin/bwrap
   does not exist; the command did not run.` The hint names the install command for this distro and
   `notre config set tools.sandbox '{"mode":"off"}'`.
2. **A cap with no `prlimit`.** Same shape, naming `prlimit` and the two ways out.
3. **An `allowWrite` path that does not exist.** `bwrap` cannot bind a missing source, so the call is refused before
   the spawn with the path, the setting and "create it or drop it".
4. **A write outside the tree.** The command runs, fails with `EROFS`, and `finalize` appends the `allowWrite` line.
5. **No filter for local sockets.** A Linux machine the filter was never run on (anything but x86-64) refuses every
   command with that reason. A kernel that does not load it makes `bwrap` stop before the command starts, and the call is
   refused with that reason.
6. **A local socket.** The command runs, its `socket` call fails with `EPERM`, and `finalize` appends a line that says so.

A command the sandbox cannot represent therefore never runs unsandboxed: it either runs inside, or fails with one
next step. The only unsandboxed run is an explicit `mode: off`.

## Linux implementation (this machine)

`bubblewrap 0.13.1` (`/usr/bin/bwrap`), `util-linux` `prlimit`, kernel `6.18.65-1-cachyos-lts`, unprivileged user
namespaces enabled (`/proc/sys/kernel/unprivileged_userns_clone` = 1), cgroup v2 unified with the `memory`
controller. Proven by hand before the code: read-only `/` (`touch /nope` → `Read-only file system`), private netns
(`/dev/tcp/1.1.1.1/80` → `Network is unreachable`, while the same probe outside hangs until its timeout), and
`RLIMIT_FSIZE` truncating a 4 MB write to 1 MiB with `File too large`.

`plugins/tools-core/test/sandbox.system.test.ts` re-proves those four against the real binary and kernel; the five
cases that need one skip on a machine with no `bwrap`, the way `packages/language-host` skips its Python cases, while
"a missing binary refuses" and "`mode: off` is the only unsandboxed run" run everywhere.

`bwrap` is not guaranteed everywhere the tools run (Ubuntu 23.10+ and the GitHub runner restrict unprivileged user
namespaces), which is why the probe decides enforcement instead of the platform name, the way
`packages/host/src/network-sandbox.ts` already probes `unshare`.

### The filter for local sockets

`plugins/tools-core/src/sandbox-socket-filter.ts` builds 11 classic BPF instructions (88 bytes). `printf` writes them into
the pipe `bwrap --seccomp 9` reads, so there is no file to leave behind. They refuse `socket(AF_UNIX, …)`, `io_uring_setup`
(it makes sockets without that call) and the x32 call table, and kill a 32-bit program, which numbers its calls otherwise.
"Only reads" (^sc3readh in [web-thread-ux.md](web-thread-ux.md)) uses the same filter.

- [x] With `tools.sandbox` at `mode: enforce` on Linux, a command could connect to `/run/docker.sock`, `/run/dbus/system_bus_socket`, `/run/user/<uid>/bus` and `/nix/var/nix/daemon-socket/socket`, with the network denied too, and ask the service behind them to write outside the workspace. The connections were measured on a fleet host on 2026-12-24; such a write was not tried. `enforce` is no default anywhere, only what a person or a project's file sets (found under ask a41krges) ^sckfktcs
- [ ] The filter runs on Linux on arm64: the machine's own architecture and `socket` numbers in `machines`, and `plugins/tools-core/test/sandbox.system.test.ts` green on such a machine. Until then `enforce` refuses every command there (from ask a41krges) ^scarm64x
- [ ] On macOS `enforce` with `network: true` closes local sockets too, Docker's first. Read in the profile (`(allow default)` with only the network rule denied), not tried (from ask a41krges) ^scmacskt

## Next: an agent shell cannot read secrets or logins

Status: `DECIDED` 2026-12-23 (orchestrator's decision, the owner may veto); not started. It comes directly after the speed
work of December 2026.

**The promise.** On macOS and Linux, a shell an agent runs cannot read the home's `secrets` folder, nor the environment
or the arguments of the server and of the processes between the server and the shell.

**Why.** `shell.run` removes `NOTRECODE_SECRET_*` from the shell's own environment, but the processes above it can still
hold a key, and a child of the same user can read that (`/proc/<pid>/environ` on Linux, `ps eww` on macOS). A made-up
variable in a parent process was readable from a child with a clean environment on two Linux hosts and one Mac
(2026-12-23). Files in the `secrets` folder are open to the same user too.

**What the sandbox does about it today.** It is off by default. With `mode: enforce` on Linux the command gets its own
process namespace and a fresh `/proc`, which should already hide the processes above it; no test proves that yet. The disk
stays readable, `secrets` included. macOS has no mechanism.

**What it has to cover.**

1. Hide the `secrets` folder from the command: an empty mount over it on Linux, a read denial on macOS.
2. Hide the processes above the command on both systems, or keep every key out of their environment and arguments.
3. Agents run through a provider's official CLI use that CLI's own shell, not `shell.run`, so the contribution on
   `shell.run` does not reach them. The CLI itself must still read its own login. How to confine its shell and not the CLI
   is open, and decides whether the promise holds for those agents.
4. A shell that cannot be confined says so where the setting is shown; it is never reported as protected.

**Proof.** A system test with a made-up secret, once in the `secrets` folder and once in the server's environment, run
through `shell.run` and through each provider CLI's shell, on macOS and on Linux. The shell looks in the folder and in the
environment and arguments of every process above it, prints counts only and finds nothing. The same test is red with the
sandbox off.

**Login folders an agent shell can open today.** Checked 2026-12-23 on two Macs and one Linux host: only whether the path
exists and may be opened; no content was read. Not every machine has all of them, and a folder in the list does not have to
hold a login.

| Kind | Paths under the user's home |
| --- | --- |
| Provider CLIs | `.claude`, `.claude.json`, `.codex`, `.config/opencode`, `.local/share/opencode`, `.copilot`, `.vibe`, `.gemini` |
| Profiles per account | `.dsh/plugins/ai-accounts/homes` |
| NOTREcode | `.notrecode` |
| Code hosts, registries, clouds | `.config/gh`, `.npmrc`, `.docker`, `.aws`, `.config/gcloud` |
| Keys and password tools | `.ssh`, `.config/op`, `Library/Keychains` (macOS; its files are encrypted) |

Which of these to hide as well is `OPEN`: `git push` needs `.ssh` or `.config/gh`, so hiding them by default breaks
ordinary work.

## Follow-ups

1. **macOS**: `sandbox-exec` is deprecated by Apple; a harder boundary is the `sandbox_init` API from a signed helper.
2. **Windows**: a restricted token plus a job object (memory and process limits) and an AppContainer profile for the
   filesystem and network view; `Combine`d ACLs on the workspace.
3. **cgroup v2 memory cap by default**: the optional `memoryCgroupMb` cap exists; replacing `RLIMIT_AS` with it by
   default and reporting a peak instead of an `ENOMEM` do not.
4. **Per-host network allow lists** (VISION 13.9) once a mechanism exists: a network namespace plus a nftables
   allow list in a helper, or a user-mode proxy.

## Measurements this plan owes

1. Startup cost of one sandboxed `shell.run` against an unsandboxed one (the `bwrap` exec plus three bind mounts).
2. Whether `mode: enforce` survives a real build in this repository (a `pnpm build` inside the sandbox), which is
   what decides the default: until that passes, `mode` stays `off`.
