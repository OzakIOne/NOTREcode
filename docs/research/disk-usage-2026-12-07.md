# Disk usage per thread: which session ate the space, and how to reclaim it safely (2026-12-07)

Question: maocode needs a first-class view of the disk its threads cost — each thread's jj workspace, `node_modules`,
scratch folder and artifacts, the shared caches, and the volume's free space — a warning before a volume runs out, and
reclaim actions that preview first and only act when the person confirms (golden rule 17). This note records the
evidence, the references studied, the outside answers to a neutral version of the need, and the plugin design that
follows. Owner ask and inspiration:
[the X post](https://x.com/blixt/status/2129704931003383841) ("set every chat's worktree, tmp dir and files folder
yourself instead of letting agents pick paths. then your disk view can name every folder by its chat").

## 1. Why, measured on this Mac (2026-12-07)

| Reading                                                 | Value                                                                                                                      | Command                                                         |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Free space at the start of the incident                 | **2.3 GB** of 461 GB                                                                                                       | owner report, 2026-12-07                                        |
| Free space after the emergency cleanup (~19:08)         | **67 GB**                                                                                                                  | `df -h /`                                                       |
| `~/dev`                                                 | **255 GB**                                                                                                                 | `du -sh ~/dev`                                                  |
| `~/dev/maocode-threads` (the fleet's thread workspaces) | **181 GB**                                                                                                                 | `du -sh /Users/astahmer/dev/maocode-threads`                    |
| Thread workspace folders there                          | **152** (`ls -d .../*/ \| wc -l`)                                                                                          |                                                                 |
| pnpm content store                                      | **22 GB**                                                                                                                  | `du -sh "$(pnpm store path)"` → `~/.local/share/pnpm/store/v11` |
| DSH's Node compile cache                                | **185 MB**                                                                                                                 | `du -sh ~/.cache/dshfiles/node-compile-cache`                   |
| maocode's own home                                      | **194 MB**                                                                                                                 | `du -sh ~/.maocode`                                             |
| pnpm metadata/download cache                            | **135 MB**                                                                                                                 | `du -sh ~/Library/Caches/pnpm`                                  |
| node-gyp cache                                          | **64 MB**                                                                                                                  | `du -sh ~/Library/Caches/node-gyp`                              |
| Largest single thread workspace                         | **3.5 GB** (`agent-web-ux`), then eight more at 2.3–2.6 GB                                                                 | `du -s -m /Users/astahmer/dev/maocode-threads/*/ \| sort -rn`   |
| Other cache directories, post-cleanup                   | Google 2.8 GB, playwright 1.9 GB, codex-runtimes 2.2 GB, qmd 2.2 GB, nub 1.8 GB, pnpm 1.2 GB, dshfiles 1.1 GB, node 364 MB | `du -s -m ~/Library/Caches/* ~/.cache/*`                        |
| One `node_modules` per workspace                        | **143 GB** across 78 trees at depth ≤ 2 (of the 181 GB total)                                                              | `find … -name node_modules -print0 \| xargs -0 du -s -m` summed |
| Thread `.tmp` scratch folders                           | **0.5 GB** total                                                                                                           | `du -s -m …/*/.tmp` summed                                      |

Caveat on the numbers: the 19:08 cleanup already removed the worst offenders, so every cache reading above is _after_ the fire. The 48 GB Node compile cache is **measured, since deleted**: the r82-disk helper measured it before removing it on 2026-12-07 (lead's report, 19:0x; not re-verifiable here because the directory is gone — the two compile caches left today are 185 MB and 364 MB). That one figure is why the shared caches are measured and shown beside the thread workspaces instead of being ignored. What the readings do show is the shape of the problem: ~181 GB in thread workspaces, ~22 GB in one shared store, and a volume at 86 %.

What went wrong, stated as the person's pain: nobody could answer _which thread_ used the space, _what inside it_ (checkout,
dependencies, scratch, artifacts), _how much would deleting it actually free_ when most of it is hard-linked to the pnpm
store or clone-shared, _which shared cache_ is bloated, and _what is safe to delete while a session is running_. The
cleanup was `rm -rf` by hand in Finder on a live machine, which is exactly the failure mode golden rules 13, 17 and 18
exist to prevent. Nothing in maocode today answers any of it: `host.metrics` reports the home volume's free space only
(`packages/host-monitor/src/contracts.ts` `disk`), the fleet has a per-worker free-disk floor
(`fleet.minFreeDiskMb`), and `leftovers.list` previews orphaned workspaces (removal through `workspaces.remove`) but
never sizes them. There is no `disk.*` operation in the registry.

## 2. The need, rephrased and asked out (ask-rephrased)

The neutral description was sent to fresh models (no repository context, `Answer from knowledge only`); the prompt and
answers are verbatim in [disk-usage-2026-12-07-seats.md](disk-usage-2026-12-07-seats.md), and §5 has the substance. What the seats converged on,
before they saw our design:

1. **The hard part is not drawing sizes.** It is attribution (which session), shared-block accounting (what deleting
   actually frees when bytes are hard-linked or clone-shared), and liveness (what a running process holds).
2. **Vocabulary from `docker system df`:** Size / Shared / Unique / Reclaimable. Almost no consumer disk tool has it, and
   it is the vocabulary a per-session row needs.
3. **Roots from Nix GC:** a live session is a GC root; a dry run prints the exact deletion list first.
4. **A staging tray (DaisyDisk's collect tray)** is the right confirmation shape: gather, review the receipt, then one
   commit.
5. **A time axis, not just a snapshot:** snapshots diffed per path turn cleanup from a monthly panic into a policy
   ("+4.2 GB overnight in session X, dependencies"), and make deduplication/compaction a reclaim action that keeps the
   session working.
6. **Warnings:** threshold crossing plus trend, one notice per crossing per day, a recovery notice; never a cron nag.

## 3. References studied

### 3.1 DaisyDisk (macOS, sunburst disk map)

- **Anatomy:** one volume map (sunburst) with a hover/selection inspector, a sidebar list of the current directory's
  children sorted by size, a collector tray at the bottom ("staged for deletion"), then one "Delete…" action with a
  confirmation that names the total.
- **Accounting is the interesting part:** hard links are detected, the first occurrence (primary link) counts and every
  parallel link is given a virtual size of 0, so folder totals do not double-count; APFS _full_ clones are treated the
  same way (first occurrence counted, rest 0) since macOS 14, and _partial_ clones are explicitly declared
  unaccountable: "macOS does not currently provide any reliable tools to count the partially shared blocks". Soft links
  count as small files ([DaisyDisk guide, hard links](https://daisydiskapp.com/guide/4/en/HardLinks/)).
- **States:** scanning with progress; hidden space and purgeable space called out separately; restricted folders need
  Full Disk Access, with a guided enable step.
- **Take:** the dedupe-by-first-occurrence rule, the virtual-0 display for links, the tray as preview, and the honesty
  about partial clones. **Skip:** the sunburst as the primary screen (it answers "which file", not "which session").

### 3.2 GrandPerspective (macOS, treemap)

- Treemap of the whole volume with zoom into folders, colour by file type/age, filtering, reveal-in-Finder
  ([site](https://grandperspective.org/)). Dense and fast for spotting one huge artifact directory.
- **Take:** optional drill-down inside one session's tree later. **Skip:** treemap as the main view and deletion from
  the map.

### 3.3 macOS Storage settings

- Categories (Applications, Documents, Developer, System Data…) each with a size and a recommendation, plus "Review
  Files" for large files and a "Reduce Clutter" action; "Optimize Storage" moves things to iCloud and removes watched
  media. Sizes are approximate and category boundaries are opaque (recall: the Developer category only appeared in
  recent macOS versions).
- **Take:** the category list with sizes and one action per category; the free-space floor warning. **Skip:** opaque
  automatic deletion, and any recommendation that does not say what will be removed.

### 3.4 `ncdu` / `dust` (terminal disk usage)

- One fast walk, one level at a time, sorted by size, breadcrumb up, `d` to delete with a confirmation, `--exclude` for
  `node_modules`, apparent-size vs disk-usage toggle, hard-link awareness; `dust` prints the largest subdirectories as a
  bar chart (`dust`/`ncdu` comparison, [2026 article](https://cleanwithcrumb.com/blog/dust-vs-du-vs-ncdu-mac/)).
- **Take:** the CLI table sorted by size, a `--path` drill-down, `--apparent` vs on-disk, and `--exclude` patterns.
  **Skip:** the interactive TUI (maocode's TUI already owns its screens; `mao disk` is a query).

### 3.5 Docker Desktop → Disk usage / `docker system df`

- `docker system df` lists Images, Containers, Local Volumes and Build Cache with `SIZE` and `RECLAIMABLE`, and `-v`
  breaks images into `SHARED SIZE` / `UNIQUE SIZE`; Docker Desktop's disk-usage panel is the same data as category cards
  with a cleanup action per category, "in use" items excluded ([CLI reference](https://docs.docker.com/reference/cli/docker/system/df/)).
- **Take:** Size / Shared / Unique / Reclaimable as the row vocabulary; per-category cleanup that refuses what is in
  use; a total reclaimable line. **Skip:** category-only granularity (our unit is the thread) and "prune everything"
  defaults.

### 3.6 npkill (developer `node_modules` cleanup)

- Scans for `node_modules`, shows path + size + last modified, multi-select, delete with confirmation; finds "old and
  heavy" dependency trees ([npkill](https://github.com/voidcosmos/npkill)).
- **Take:** `node_modules` as a first-class reclaim unit with last-modified age, and a "select old and large" default.
  **Skip:** hard-link-blind sizes and no liveness check.

### 3.7 pnpm store prune

- `pnpm store prune` removes unreferenced packages, deletes expired `pnx` cache entries and the metadata cache first,
  and "displays the total size of removed files"; it is explicitly safe and only costs a re-download
  ([pnpm store docs](https://pnpm.io/cli/store)). `pnpm store status` verifies installed packages against the store.
- **Take:** the store's own cleanup is the reclaim action (through the tool that owns it), never a walker that guesses
  which store files are dead; report the tool's own freed total.

### 3.8 Nix garbage collection (roots and dry run)

- `nix-store --gc --print-roots` / `--print-dead` show what pins store paths and what a GC would delete, and the GC is a
  dry run unless asked; `nix-tree` shows the transitive closure and what disappears if a path is removed
  (recall: `nix-store --gc` semantics).
- **Take:** the mental model — a live session, a supervised process, a recent write and an unknown owner are all roots;
  the preview prints the exact list and "would free" number; the execution is opt-in.

### 3.9 Xcode DerivedData and VS Code workspace storage

- Xcode's DerivedData is generated, safe to delete and costs a slower first build; Xcode's Settings shows it and the
  delete is one click ([2026 guide](https://1dot.ai/blog/clean-xcode-cache-mac)). VS Code keeps per-workspace state
  under `User/workspaceStorage` and, for agent worktrees, lists worktrees with a delete action.
- **Take:** label every generated reclaim ("rebuilds on next setup: slower first run") and attribute folders to the
  workspace/session that owns them, never to a guessed path. **Skip:** copying VS Code's storage layout as a model for
  ours.

### 3.10 The X post (thread-named folders)

- "Set every chat's worktree, tmp dir and files folder yourself instead of letting agents pick paths. Then your disk view
  can name every folder by its chat" — the attribution trick is _we choose the paths_, so the view can say
  "server 6.32 GB" instead of `/tmp/xyz`.
- **Take:** attribute by the owner that declared the path (a thread's workspace record, an artifact owner, a configured
  root with a label), and an explicit "unattributed" bucket for everything else, instead of guessing from names.

## 4. Comparison table: element → best reference → maocode today → verdict

| Element                                     | Best reference                                                          | maocode today                                                                           | Verdict                                                                         |
| ------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Attribute space to one thread/session       | X post (choose paths, name by chat) + VS Code per-workspace storage     | None; `host.metrics` has the volume only                                                | **Copy**: owner-declared roots, `unattributed` bucket                           |
| Size / shared / unique / reclaimable        | `docker system df -v`, Docker Desktop                                   | None                                                                                    | **Copy** the four numbers; compute with an inode-set walk                       |
| Hard links and full clones counted once     | DaisyDisk                                                               | None                                                                                    | **Copy** the first-occurrence rule; partial clones marked unknown               |
| What deleting frees now                     | Nix GC `--print-dead`, Docker "RECLAIMABLE"                             | `leftovers.list` says removable, not how much                                           | **Copy**: `reclaimableBytes` per item, measured delta after                     |
| Preview then confirm, removable ops         | Nix dry run, DaisyDisk tray, Docker cleanup sheet                       | `leftovers.remove` needs `confirm: true`; `workspaces.remove` refuses unintegrated work | **Adapt** into one preview receipt + `confirm: true`                            |
| Shared cache cleanup through its owner      | `pnpm store prune`                                                      | None                                                                                    | **Copy**: run the owner's prune, report its freed total                         |
| Dependency tree as a reclaim unit           | npkill                                                                  | None                                                                                    | **Copy** with age and liveness, not raw deletion                                |
| Warning before the volume fills             | macOS Storage (free-space warning), Docker disk-usage alerting (recall) | None                                                                                    | **Adapt**: floor + percent, one notice per crossing/day, recovery notice        |
| First screen: categories + one action each  | Docker Desktop, macOS Storage                                           | None                                                                                    | **Copy**: volume header, then Threads and Shared stores                         |
| Fast scan, off the request path             | ncdu (one walk), VS Code (per-workspace index)                          | N/A                                                                                     | **Adapt**: persistent per-path snapshot, incremental, stale-while-revalidate    |
| Treemap/sunburst to spot one huge directory | GrandPerspective, DaisyDisk                                             | N/A                                                                                     | **Skip** for v1; optional drill-down later                                      |
| Time axis: what grew and why                | none in the field (seats' idea)                                         | N/A                                                                                     | **Build**: snapshot diff per path ("+4.2 GB overnight: thread X, dependencies") |

## 5. Round-1 answers, verbatim

Prompt: the neutral description in [disk-usage-2026-12-07-seats.md](disk-usage-2026-12-07-seats.md). Seats: DeepSeek 4.1 Flash (OpenCode Go, mathias), GPT
Sol (`codex exec -s read-only`), Mistral Vibe (`vibe -p`). The full verbatim text is kept in
[disk-usage-2026-12-07-seats.md](disk-usage-2026-12-07-seats.md); what follows is each answer's substance, in the
answer's own order.

### Sol (codex)

Keep DaisyDisk, Docker Desktop, DevCleaner and GrandPerspective, in that order: DaisyDisk for the scan, drill-down and
select-then-delete; Docker for separate categories with cleanup near the resource; DevCleaner for typed artifact groups;
GrandPerspective only as a secondary map. Build the inventory and accounting first: stable session identity, register
checkout/dependencies/scratch/build output at session start, shared caches separately with their consumers; show on-disk,
shared and expected-to-free; mark estimates as estimates and rescan after cleanup to show the actual change. The first
screen answers "what is filling this volume": free space and threshold at the top with a volume bar and scan freshness,
sessions ranked by estimated safe release, each with its parts and running/idle state, shared caches in their own list
with consumers and no double counting. Preview before confirm, listing exact items, locations, expected freed, shared
data that may remain, protected or uncertain items, then require an explicit confirmation naming the selection. Moving
to Trash is reversible but may not free space yet — label it honestly and use a clearly named permanent removal that
reports the post-cleanup scan. Liveness must fail closed: a process check or a last-used date cannot prove a directory
is safe; have the launcher register ownership and hold a live lease, use the package manager's own cleanup, and protect
anything whose active use cannot be determined, saying why. Warn early without nagging: macOS notification by default,
both an absolute free-space floor and a percentage, rate-limited repeats, a recovery notice, current free space, what is
growing and the safest preview. Keep scanning off the UI thread with a cached inventory, filesystem events and periodic
reconciliation, and show staleness. Extra idea: a runway per session — recent growth and "at this rate, free space hits
the floor in…", warning or deferring a new session at launch when projected use would cross the floor.

### Vibe (Mistral)

The hard part is attribution, shared-block accounting and liveness; port the patterns, not the screenshots. Docker
`df -v` is the best model for the accounting problem (Size / Shared / Unique / Reclaimable); ncdu is the best engineering
model for the scan (fast walk, sorted drill-down, excludes, apparent vs disk usage, hard-link awareness); nix-store GC is
the only mainstream precedent for "what does deleting X actually free", with roots pinning things alive and a dry run
that prints the path list; DaisyDisk has the best first screen and the collect-tray staging metaphor. Skip sunburst and
treemap as the primary screen, whole-volume-only framing, and any recommendation without a receipt. Three levels, one
flow: volume → (sessions ‖ shared stores) → inside one session. First screen: free-space bar with a trend and a
projection, then two ranked lists (sessions by exclusive bytes with an inline composition bar, last activity, state chip,
running rows dimmed and excluded from batch selection by default; shared stores with a reclaimable number). For clone
groups, name the group and split its shared bytes rather than double counting. Per-session attribution carries exclusive
size, shared size, composition, last activity and state. Preview is a receipt, not a dialog: exact selector, the path
list collapsed to counts, freed split into exclusive vs shared-shrink, an explicit skipped list, default to
quarantine/trash with a restore window, typed confirmation above a threshold or for shared stores, and re-validate the
preview just before executing to catch stale numbers. Warnings combine threshold crossing with trend: a menu-bar number,
an OS notification at 80/90 % with one primary action and a safe default, a daily digest; one per threshold per day,
escalate only if the trend worsens. Speed: one full walk then incremental (per-path size, file id, mtime, FSEvents),
stale-while-revalidate with an "as of 4 min ago" chip, shared-store stats from each store's own API. Extra idea: a
per-session space ledger with deltas, so the best reclaim action stops being deletion — deduplicate identical dependency
trees into the content store or re-materialise a copy from the shared base.

### Flash (DeepSeek 4.1, answer truncated at its output limit)

Build a session-aware storage dashboard, not another file browser. DaisyDisk: keep the overview, the collector tray and
the explicit delete, but do not show logical size as freed and make the top level sessions + shared caches, with running
sessions locked. GrandPerspective: fast treemap drill-down to find one huge artifact directory, but never delete from the
map. Docker Desktop: the best developer cleanup semantics — category cards, in use vs reclaimable, a checkbox cleanup
sheet, total reclaimable, disabled in-use items, explicit confirmation. npkill: the closest to the dependency cleanup
problem (path + size + last modified, multi-select, confirm), adapted to physical unique size and running-session
awareness. (Its answer to questions 2–4 was cut off by the seat's output limit; round 2 asked it again.)

## 6. Design: `plugins/disk`

A new plugin (working name `disk`), not an extension of `host-monitor`: host-monitor samples the machine and owns the
Host panel; this one owns _attribution_ — which thread, which root, what dies with it — and the reclaim lifecycle.
It _reads_ `host.metrics` for the volume instead of sampling it a second time (golden rule 15), and it _removes_ through
the operations that own each item (`workspaces.remove`, `artifacts.remove`, the package manager's own prune), never with
its own `rm`. It is off until the volume is configured? No: the panel and the warning work with no configuration
(volume + a `df`-based floor), and the _walk_ needs at least one declared root; with none it says which setting names one.

### 6.1 Operations (every channel, golden rules 3 and 12)

| Operation            | Kind           | What it answers                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `disk.usage`         | query          | The snapshot: volume (`totalBytes`, `availableBytes`, `usedBytes`, threshold, trend), `threads[]` (`thread`, `title`, `state`, `sizeBytes`, `uniqueBytes`, `sharedBytes`, `breakdown` per role, `lastWriteAt`), `stores[]` (`id`, `kind`, `path`, `sizeBytes`, `reclaimableBytes`, `consumers`), `unattributed[]`, `scan` (`at`, `ageMs`, `state`, `walked`, `estimated`, `errors`) |
| `disk.scan`          | mutation       | Starts an incremental walk off the request path; answers a scan id and the span it records. Never blocks a read                                                                                                                                                                                                                                                                     |
| `disk.preview`       | query          | A receipt for a proposed reclaim: input `{ kind, ids }` → `{ items, bytesUnique, bytesSharedStays, skipped[], estimate, stale }`. Changes nothing                                                                                                                                                                                                                                   |
| `disk.reclaim`       | mutation       | `confirm: true` **and** the preview's `expectedFreeBytes`; re-validates the selection against a fresh reading, removes through each item's owning operation, measures `availableBytes` before and after, answers the receipt or a refusal naming what changed                                                                                                                       |
| `disk.roots`         | internal query | The contribution seam: `workspaces-jj` contributes each thread workspace with its thread, `artifacts` its artifact root, `processes` its log root, `cache` its store directory; a configured root contributes itself. A root nobody contributes stays `unattributed`                                                                                                                |
| `disk.headroom`      | query          | The pre-flight: `{ needBytes }` → whether a heavy install/build fits above the floor, and if not, the ranked suggestion that would. The cheapest way to stop filling the disk is to refuse before the fill                                                                                                                                                                          |
| `disk.rootAssign`    | mutation       | Writes one configured root (path + label + kind) so the next walk attributes it; the inline "assign this folder" in the unattributed bucket. Configuration, not deletion, so no `confirm` field                                                                                                                                                                                     |
| `disk.reclaimLedger` | query          | Every past reclaim: promised bytes, measured bytes at settle, the rolling estimate error per kind. Shown next to the estimate it corrects (§6.7)                                                                                                                                                                                                                                    |

`threads[].state`: `running` (a turn is executing), `idle` (no turn, last write < N days), `stale` (last write ≥ N
days), `unknown` (the liveness check could not answer — treated as running for reclaim). `breakdown` roles: `checkout`
(everything but the next three), `dependencies` (`node_modules`, `.venv`, `target`, `vendor`), `scratch` (`.tmp`,
`tmp`), `artifacts` (build output, logs).

### 6.2 Measuring unique bytes (the part naive tools get wrong)

1. **One walk over all roots at once**, with a global `(device, inode)` map. For a file that has only one link it is
   charged to its root as `unique`. For every multiply-linked file (a `node_modules` file hard-linked into the pnpm
   store, a workspace file hard-linked between two checkouts) the walk records the **holder set**: which roots reach that
   inode. Then, per root: `uniqueBytes` = inodes whose holder set is exactly that root; `sharedBytes` = the rest of its
   bytes. This is order-independent, unlike DaisyDisk's "first occurrence counts" rule, which makes a folder's unique
   size depend on the order the scan happened to reach the folders (caught by Sol in round 2). Holder sets are stored
   only for multiply-linked inodes (the exceptions, not the million single-link files), capped at 8 roots plus "more".
2. **Reclaimable is computed for the selection, not the row.** A preview answers: for every inode reachable from the
   selected items, do _all_ of its holders belong to the selection? If yes its bytes die, if no they stay. So deleting
   one workspace that links the store frees almost nothing, deleting thirty of them frees a lot, and the receipt shows
   `bytesUnique` (dies with this item alone), `bytesSet` (dies with the whole selection) and `bytesStayShared`. This is
   Docker's SHARED/UNIQUE pair, made exact for a set.
3. **On-disk bytes, not apparent bytes:** use the allocated block count (`stat` blocks × block size) where the platform
   reports it; a JS `stat` walk that reports logical size lies about sparse files and compressed volumes. `--apparent`
   shows the logical sum for comparison (ncdu's toggle), and any root where blocks are unavailable is labelled logical.
4. **Clones (APFS) and reflinks (btrfs):** a full clone (`cp -c`, Finder "Duplicate") or a btrfs reflink shares
   extents and cannot be detected from a JS/Effect walk; partial clones cannot be counted even by native tools
   (DaisyDisk says so itself). The rule is the same on both platforms: hard links are counted exactly (inode holder
   sets), and a copy-on-write copy is two files that look independent to the walk, so the volume says **estimated**
   (macOS: APFS; Linux: `stat -f -c %T` reporting btrfs), bounded by comparing every root's on-disk bytes with the
   volume's `usedBytes`. After a reclaim the measured `availableBytes` delta is the truth, and the receipt says it
   replaced the estimate.
5. **The store is not deletable by us:** a shared store's `reclaimableBytes` comes from its owner (for pnpm, the answer
   its own prune reports or the size of unreferenced packages; for the Node compile cache, entries whose source hash is
   gone). The plugin shows the number and runs the owner's prune; it never walks a store and deletes store files.
6. **Every root contribution is validated**: an absolute path, inside a configured or contributed root, never a symlink
   that escapes it; a refused root is listed with the reason. Roots are keyed by their real path set, not by session, so
   a resumed session, a fork, a moved root or a subagent sharing a checkout shows as `3 sessions share this checkout`
   instead of becoming three wrong rows (Vibe, round 2).

### 6.3 Fast: off the request path, cached, incremental

1. The walk runs in a background fiber under a span (`disk scan`), one per installation at a time, cancellable. No
   operation call waits for it.
2. Per-directory records persist in the plugin's SQLite table (`disk_entries`: path, `mtimeMs`+`size` of the directory
   itself, `childCount`, role, `uniqueBytes`, `sharedBytes`, `inode`, `walkedAt`). A rescan re-stats a directory and
   walks it only when its mtime, child count or role changed; otherwise the cached subtree total is reused. A file that
   grows inside an unchanged directory is missed by that rule, so a **full reconcile** runs nightly (or after N
   incremental misses), and the snapshot says which it was.
3. `disk.usage` always answers from the last snapshot. Freshness is **per root** (a global "as of 4 min ago" is wrong
   for whichever root is oldest): the header shows the worst-case age, expandable to each root's age. It schedules a
   refresh when that root is older than `disk.scanMaxAgeMs` (default 10 min) and returns `stale: true` instead of
   blocking (ux-pattern S3: the previous value dimmed, never an empty box).
4. The scan has explicit states — `queued`, `running` (directories walked, bytes so far), `done`, `partial`, `failed`
   with the reason — so a person does not click Rescan three times, and the panel can show progress instead of a spinner.
5. The warning check never walks: it reads the volume through `host.metrics` (or the same cheap `statfs`) every 5
   minutes.
6. **The full-disk path is designed, not an afterthought** (a volume at 0 bytes is the moment that matters): the last
   snapshot stays immutable and cheap to serve, the scan degrades (directory totals, capped depth, no block reads) instead
   of failing, the plugin keeps a small reserved budget so its own receipts and logs can still be written, and a panic
   path removes only self-owned regenerable scratch under a bounded budget, named in the receipt. At 100 % the person
   often cannot render a normal preview, so the panic path must work from one small command (`mao disk rescue`).
7. Budgets to prove in phase 2, measured on this Mac: full walk of the fleet's roots once, then an unchanged rescan
   under 5 % of it; `disk.usage` under 50 ms on a 500-root snapshot; the panel first paint under 200 ms with the
   snapshot cached.

### 6.4 The warning

`disk.lowSpace` notification through `notify.publish` (the producer seam in
`packages/runtime-contracts/src/notifications.ts`), received by `inbox` (attention item with one action: "Review
storage") and `notification-os`. Rules: fires when `availableBytes < max(floorBytes, totalBytes × percentFloor)`; once
per crossing per day; `notify.resolve` when the volume recovers and the state re-arms on the next crossing; the body
carries current free space, what grew since the last snapshot and the reclaimable idle total. The trigger is the
**absolute floor**, not a forecast: a linear projection on a sawtooth workload (installs spike, prunes drop) is how a
warning surface teaches people to ignore warnings. Trend is shown as a fact — "grew 4.2 GB in 24 h" — and any "floor in
~6 days" line is conditional, names its window, and suppresses itself when the variance is high (Sol and Vibe, round 2).
Settings: `floorBytes` (default 15 GiB), `percentFloor` (default 5 %), `notify` (default on — a warning is cheap and the
whole point), `scan` (default on), `scanMaxAgeMs`, `staleAfterDays` (default 7). A status item in the header shows free
space (host-monitor already offers one; the disk plugin does not declare a second — the panel is the surface).

### 6.5 Reclaim, preview-first, two flows (golden rule 17)

**Session reclaim and shared-store reclaim are separate flows with separate confirmations.** One confirmation that both
deletes sessions and prunes the shared store is how a person bricks a week; the store prune is the only genuinely
irreversible large action and gets the strictest preview.

1. **Selection** is a typed item: `thread-workspace`, `thread-dependencies`, `thread-scratch`, `thread-artifacts`,
   `store-prune`, `artifact-release`. Nothing is preselected (a pre-checked destructive set is "prune everything"
   wearing a hat); instead one ranked suggestion line ("3 sessions, 18.4 GB, idle > 2 h, nothing pending") loads _into_
   the receipt for review. The UI cannot add a `running`/`unknown` item; the CLI may name one, and the preview lists it
   as blocked with an action, not a sentence: "reclaim at end of turn" or "stop the session, then reclaim".
2. **Preview** (query, no side effects): exact items (paths collapsed to counts), `bytesUnique` (dies with that item),
   `bytesSet` (dies with the whole selection), `bytesStayShared` (held by something that remains), `skipped[]` with the
   reason (live session, recent write, unknown owner, unintegrated work), the **rebuild cost** per item ("dependencies:
   `pnpm install`, ~40 s measured" — the column that turns reclaim into a real tradeoff), and the snapshot's per-root
   age. This is the receipt DaisyDisk's tray, Nix's `--print-dead` and Docker's cleanup sheet converge on.
3. **Confirm** requires `confirm: true` and the preview's `expectedFreeBytes`. There is no second token system:
   `disk.reclaim` is a write operation whose description says a person runs it, and the kernel's human-only approval
   path gates it (the same gate `host.kill` uses; plugin rule 2, one concern, one system). An agent gets `disk.preview`
   and `disk.headroom` and is refused the removal. A mismatch (the volume, an item or its owner changed) returns a fresh
   preview and changes nothing.
4. **Execute** through the owner, re-validating every gate at execution time, not at preview time (minutes pass between
   confirm and delete): workspace tree → `workspaces.remove` (which already refuses unintegrated work unless forced);
   dependencies/scratch/artifacts → the plugin's own removal of _only_ those roles, inside the workspace it validated,
   each item taking an owner marker so a human and a scheduled reclaimer cannot collide; store → the store's own prune via
   `ChildProcess`; artifact → `artifacts.remove`. A divergence is reported, never forced ("2 skipped: became live").
5. **Trash is not space.** On the same volume a move to the trash frees nothing, so it is not the default here: the big
   items (dependencies, scratch, artifacts) are regenerable and are deleted permanently with their rebuild path and cost
   named; trash is offered only for something expensive to recreate. The receipt says which happened ("moved to trash;
   space retained" vs "freed now") — Vibe's round-2 correction of the round-1 answer.
6. **Report**: measured `availableBytes` delta at settle (the only number that is true), per-item result, a failed item
   named with its hint, and a ledger row: promised bytes vs measured bytes. The ledger's rolling error per kind is shown
   next to every estimate that follows it (§6.7).
7. **Never**: a path a live thread uses (a turn is running, a supervised process cwd is inside it, it was written within
   `liveWriteWindowMs`, or its owner is unknown), a root outside the declared set, a symlink that points outside it, a
   store's own internals, and anything without a fresh preview.

### 6.6 The screen (replicate-best shape)

One "Storage" panel (panel kind `disk`, plus Settings › Storage for roots/thresholds), the same data as `mao disk` and
an agent tool:

1. **Header**: volume name and path, `used / total` bar with the threshold drawn as a tick, free space, and an
   attribution coverage number ("98.2 % of walked bytes attributed" — a growing unattributed bucket makes the total
   untrustworthy, which kills this surface). Freshness is the worst-case per-root age ("as of 4 min ago · Rescan"),
   expandable to each root. Trend is a fact ("grew 4.2 GB in 24 h"); a projection only when the history supports it,
   naming its window and suppressing itself under high variance.
2. **Threads** table, default sort reclaimable desc: name (thread title, not an id), state chip, **Reclaimable** as the
   number that drives the decision, a two-tone bar of unique vs shared bytes (what dies vs what stays — the page's
   question), last write, checkbox. The four facts (Size / Shared / Unique / Reclaimable) live in the expansion next to
   the composition bar (checkout/dependencies/scratch/artifacts, the diagnostic layer), so the row is not four numbers
   trained to be ignored. A blocked row still states its honest facts ("8.4 GB reclaimable — blocked: turn running")
   and offers the recovery as an action: "reclaim at end of turn". No preselection; one ranked suggestion line ("3
   sessions, 18.4 GB, idle > 2 h") loads into the receipt for review.
3. **Shared stores** list: name, path, size, reclaimable, consumers, and one action ("Prune…") that opens its **own**
   receipt flow — the irreversible one gets the fullest preview, not the shortest.
4. **Unattributed** collapsible bucket: the bytes, why attribution failed (outside declared roots, root declared late,
   moved, permissions), and "Assign this folder…" writing a root rule the next walk honours.
5. **Reclaim sheet**: the receipt from §6.5, with the freed split (unique / set / shared-stays), the rebuild cost per
   item, skipped items with actions, `Reclaim N GB` as the single primary action, and the permanent/trash distinction
   next to it.
6. **States**: empty ("No roots yet — add a folder" with the setting), one root, 500 roots, scan queued/running with the
   old numbers dimmed, partial with the path that was skipped, failed with the probe and what fixes it. Phone 390 px: one
   column, the unique/shared bar under the name, 44 px rows (ux-patterns F5).
7. **URL state**: sort, filter, selected ids and the open receipt live in the typed URL state (ux-patterns N1); drafts
   and the confirmation stay out.
8. **Accessibility**: numbers are `tabular-nums`, status is a chip with a word (not colour alone, F4), the bars carry a
   text equivalent, the sheet traps focus and restores it (K5).

### 6.7 Rules, risks and open questions

1. **Estimated is a first-class state** (golden rule 19): clone-shared bytes, partial clones, a store whose owner cannot
   answer, a liveness probe that timed out — each shown as `?`/estimated with the reason, never rounded into a confident
   number.
2. **The biggest risk is not deletion, it is authoritative-looking numbers that are wrong.** Clone-aware bytes are
   undetectable from a JS walk, allocated size can still be wrong for compressed volumes, attribution is a heuristic,
   incremental scans drift, and trash frees nothing. The destructive path is fail-closed, but nothing guards the numbers,
   and a panel whose first promise frees 2 GB of 12 becomes decoration. Mitigation: the **reclaim ledger** (promised vs
   measured bytes, rolling error per kind shown next to the estimate it corrects, "last 5 reclaims: promised 12.1 GB,
   freed 5.8 GB — clones") and a gate that blocks bulk confirmation while the stated uncertainty for a selection exceeds
   a fraction of its own size or while coverage is below a threshold (Vibe, round 2).
3. **Liveness is fail-closed**: `running` from the thread's own status; a supervised process whose cwd is inside the
   path (from the supervisor's records, not a `lsof` scrape if avoidable); a write within the window; unknown owner →
   protected. A lease (`disk lease <root>`) is the explicit way for an external harness to hold a root.
4. **Agents get read and propose, never self-authorize**: `disk.usage`, `disk.preview`, `disk.headroom` are open to an
   agent; `disk.reclaim` is human-only through the existing approval path. The preventative verb (`disk.headroom`) is the more
   valuable one: a heavy install asks "is there room for this build" before it fills the disk.

5. **Scale**: 500 roots, ~1 M files, one walk; the snapshot table is bounded (one row per directory, pruned when a root
   disappears) and the receipt is capped (`maxItems`), with "and N more" instead of a giant list.
6. **Portability**: the walk uses Effect `FileSystem`/`Path` (no `node:*`); allocated-block and inode readings come from
   the platform's stat where Effect exposes them, otherwise from one adapter with the reason, listed in
   `packages/transport/test/no-node-imports.test.ts`. APFS-specific labels disappear on Linux (ext4/btrfs hard links work
   the same; reflinks are the Linux clone case and share the same "estimated" label).
7. **Privacy**: paths are local, never sent to a model or a peer by default; a paired host's view needs the `disk` grant
   the host-monitor reads already use (peer operation `peers.disk.usage`), and the receipt never includes file contents.
8. **Decided (lead, 2026-12-07)**: the first release measures **only declared roots** — each thread workspace from
   `workspaces.list`, the caches maocode knows (the pnpm store path and the Node compile cache), and any folder a person
   assigns. No whole-home walk and no Full Disk Access; walking everything is a later setting, not the default, because
   the owned, bounded set is what the plugin can attribute and what a person can confirm.
9. **Open**: whether a thread's `node_modules` should be reclaimed by the plugin or always rebuilt from the recipe (the
   latter is safer and slower); whether the dependency tree belongs in the workspace recipe at all (a shared store per
   project would make most of the problem disappear — Vibe's compaction idea, a plan row of its own); directory-level
   incremental reuse, now measured: a full walk of the 152 real workspaces reads 9 559 806 files and 842 216 folders in
   293 s (32 584 files/s, `bench/disk-walk`), which is why v1 keeps the snapshot cached and the walk in a background fiber
   and defers per-directory reuse to a second pass with these numbers as its baseline.

## 7. Adopt / adapt / reject log (adopt-from-reference)

| Item                                                                                             | Source                                         | Verdict    | Why                                                                                                                                       | Where it lands                  | Proof (phase 2)                                                                         |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| First-occurrence unique counting for hard links/full clones; partial clones marked unaccountable | DaisyDisk guide, hard links                    | **adapt**  | The published, honest rule, but first-occurrence makes unique size scan-order dependent (Sol, round 2); we keep the honesty, not the rule | `plugins/disk/src/walk.ts`      | test: two hard-linked files, one root each → unique sums to one file, order-independent |
| Collector tray = preview basket                                                                  | DaisyDisk                                      | **adopt**  | Preview then one commit matches golden rule 17                                                                                            | reclaim sheet                   | test: preview selects nothing running, confirm required                                 |
| Size / Shared / Unique / Reclaimable                                                             | `docker system df -v`                          | **adopt**  | The vocabulary the per-thread row needs                                                                                                   | `disk.usage` fields             | schema test                                                                             |
| Per-category cleanup that refuses in-use items                                                   | Docker Desktop disk usage                      | **adapt**  | Ours is per item and per root, refusal from liveness                                                                                      | `disk.reclaim`                  | test: running thread refused                                                            |
| Roots + dry run printing the deletion list                                                       | Nix GC                                         | **adapt**  | Live session/process/recent write = root; preview prints items                                                                            | liveness + preview              | test: lease protects a root                                                             |
| Store cleanup through its own tool                                                               | `pnpm store prune` docs                        | **adopt**  | The owner knows what is unreferenced; we only report                                                                                      | store contribution              | test: prune invoked, freed reported                                                     |
| Dependency tree as a reclaim unit with age                                                       | npkill                                         | **adopt**  | `node_modules` is the bulk here                                                                                                           | `thread-dependencies`           | test: selection by age                                                                  |
| One fast walk, sorted table, `--exclude`, apparent vs disk                                       | ncdu/dust                                      | **adapt**  | CLI surface                                                                                                                               | `mao disk`                      | CLI capture                                                                             |
| Volume bar with threshold + category actions                                                     | macOS Storage settings                         | **adapt**  | Warning + one action per row                                                                                                              | panel header                    | capture 1280/390                                                                        |
| Free-space warning + recovery notice, rate-limited                                               | Sol/Vibe answers (recall, no product verified) | **adopt**  | Cheap and the point of the ask                                                                                                            | `disk.lowSpace`                 | test: crossing notifies once, recovery resolves                                         |
| Per-session space ledger (delta over time)                                                       | Vibe answer                                    | **adopt**  | Turns cleanup into policy; nearly free from snapshots                                                                                     | snapshot diff rows              | test: two snapshots yield a delta                                                       |
| Reclaim ledger: promised vs measured bytes, rolling error per kind                               | Vibe round 2                                   | **adopt**  | The numbers are the weak part; the ledger is the cheapest guard                                                                           | `disk.reclaimLedger`            | test: promised 10, measured 4 → error recorded                                          |
| Rebuild cost per reclaim item                                                                    | Vibe round 2                                   | **adopt**  | Turns reclaim into a real tradeoff ("deps: `pnpm install`, ~40 s")                                                                        | preview receipt                 | test: cost present for dependencies                                                     |
| Reclaim only through the human-only approval path; agents get read + propose + headroom          | Sol and Vibe round 2; plugin rule 2            | **adopt**  | The agent is also the workspace owner and must not self-authorize                                                                         | `disk.reclaim`, `disk.headroom` | test: an agent's call is refused, a person's goes through                               |
| Separate store-prune flow and confirm from session reclaim                                       | Vibe round 2                                   | **adopt**  | Mixed confirmation is how a week gets bricked                                                                                             | panel + CLI                     | test: one flow cannot carry both kinds                                                  |
| Trash as the removal default                                                                     | Vibe round 1 (dropped in round 2)              | **reject** | On the same volume trash frees nothing; the big items are regenerable                                                                     | —                               | —                                                                                       |
| Pre-checked "select idle and large"                                                              | Vibe round 2                                   | **reject** | A pre-checked destructive set is "prune everything" with a hat                                                                            | ranked suggestion line instead  | —                                                                                       |
| Sunburst/treemap as the primary screen                                                           | DaisyDisk, GrandPerspective                    | **reject** | Answers "which file", not "which thread"; heavy                                                                                           | —                               | —                                                                                       |
| Opaque "smart cleanup" recommendations                                                           | macOS Storage, CleanMyMac-style                | **reject** | A receipt or nothing (owner rule; golden rule 17)                                                                                         | —                               | —                                                                                       |
| Deleting a raw path without an owning operation                                                  | —                                              | **reject** | Two writers for one folder                                                                                                                | —                               | —                                                                                       |
| FSEvents watcher in v1                                                                           | Vibe answer                                    | **defer**  | Incremental mtime + nightly reconcile is enough while a rescan is cheap; reopen if the measured walk is too slow                          | 31-deferred                     | —                                                                                       |

## 8. Round 2 (default design shown to the seats)

Prompt: [disk-usage-2026-12-07-seats.md](disk-usage-2026-12-07-seats.md). Answers verbatim in the same note. Recorded after the round-1 answers so the critique
[disk-usage-2026-12-07-seats.md](disk-usage-2026-12-07-seats.md). Recorded after the round-1 answers so the critique
cannot rewrite them. Flash returned no round-2 answer (its whole budget went to reasoning); Sol and Vibe answered.

**Sol** called the default strong and changed three things. (1) A seen-inode walk that assigns each inode to its first
path makes "unique" depend on scan order: keep shared references as a group and compute reclaimable for the _whole
selected set_ by which references remain; show OS-reported allocated bytes separately from logical size; treat
post-cleanup free-space delta as an estimate since other disk activity moves it. (2) Trash frees nothing until emptied —
say "moved to trash; space retained" and show permanent cleanup separately; directory mtime misses writes inside a
directory, so use change events where available plus periodic full scans while keeping the snapshot age visible. (3) The
projection needs a rate window and enough history; define "large" with a visible threshold; keep the preset as a
preview, then recheck session state and item identity immediately before deletion. It dropped the visual layout as the
main model and the claim that a first-seen walk is enough for per-session reclaimable space. Its biggest risk: a stale
preview deletes after a session becomes active — recheck liveness and stable identity in the owning operation just
before deletion, skip changed items and refresh the receipt.

**Vibe** changed more, and its critique is the sharpest input in this note. The row's bar should encode **unique vs
shared** (what dies), with category composition moved into the expansion; the row keeps Reclaimable only, and the four
facts stay honest even on a blocked row ("8.4 GB reclaimable — blocked: turn running"), because Reclaimable is a fact and
eligibility is a separate gate. Disabled running rows get an **action** ("queue for end of turn"), not a sentence. Drop
the header projection: a linear fit on a sawtooth workload teaches people to ignore warnings; keep the absolute floor
and show trend as a fact. Move the ceremony toward the irreversible: store prune needs the **fullest** receipt and its
own confirm, separate from session reclaim. Invert the trash default: permanent delete for regenerable items with a named
rebuild path and **rebuild cost**, trash only for precious ones. Make unattributed a **coverage number** with why it
failed and inline assignment, not a graveyard. Freshness is **per root**, with queued/running/failed states. Group by
**owned path set**, then session (resumed sessions, forks and subagents share a checkout). Re-validate at execution, with
a per-item owner marker so a human and a scheduled reclaimer cannot collide. Drop the pre-checked selection for a ranked
suggestion. **Design the full-disk path**: immutable last snapshot, degraded scan, a reserved budget and a panic path
that prunes self-owned regenerable scratch, because at 100 % the person cannot render a normal preview. Give the agent
read + propose and a **pre-flight headroom** verb. Use allocated blocks, label logical where blocks are unavailable. It
dropped from round 1: the sunburst for the shared/unknown bucket, trash-plus-undo as the safety story, the
"biggest folders" landing view, "find large files", continuous background scanning, per-directory quotas as the primary
mechanism, and the pre-checked "clean top N". It doubled down on unique-inode accounting. Its biggest risk is not
deletion but **authoritative-looking numbers that are wrong**; cheapest reduction: ship the reclaim ledger (promised vs
measured, rolling error shown next to the estimate, gate bulk confirms on uncertainty and coverage) before the trend
arrow.

Both corrections are folded into §6.2–§6.7 above: holder-set accounting and set-level reclaimable, permanent-delete
default with rebuild cost, per-root freshness and scan states, coverage and inline assignment, the separate store flow,
per-item owner markers and execution-time revalidation, the full-disk path, `disk.headroom`, and the reclaim ledger.

## 8b. What phase 2 measured (2026-12-07)

1. **The walk**, `bench/disk-walk`, one process, the real 152 thread workspaces of this Mac: 9 559 806 files, 842 216
   folders, 194 047 254 528 on-disk bytes, **293 s** wall time (32 584 files/s), 0 errors, not truncated. With the default
   2 M-file budget it stops at 2 000 000 files and 39.7 GB in 50 s and says it is partial. So a full walk is a five-minute
   background job, not a request-path read, and `disk.usage` answers from the snapshot with its age.
2. **Hard links in the real workspaces**: `sharedBytes = 0` for all of them — these `node_modules` are copies, not links
   into the pnpm store (one sampled file was `nlink=1`), which is why deleting a workspace there really frees its bytes.
   The holder-set path still matters for the store it found (22 GB) and for any install that links.
3. **The panel captures**: `apps/web/artifacts/generated/panel-disk-{desktop,phone}.png` from the proof generator (empty
   scratch state), plus the populated scenes `apps/web/artifacts/scene-disk-*-{1280,390}-dark.png` from the scene
   capture runner, which is the pair the visual council judges.
4. **Deviations from the design above, kept honest**: reclaim covers a whole thread workspace and a shared store's own
   prune (a role-level reclaim — dependencies only — is deferred until the holder sets carry roles); the panel's state is
   sort + expanded row in the URL, not filters; the watcher reads the volume every 5 minutes (`disk.watchIntervalMs`)
   and the same check also runs on every `disk.usage`, so a warning fires without the panel open.

## 8b2. The Leftovers split (2026-12-08)

The owner's leftovers ask (r84-leftovers, plan row 28)
splits the two panels by question, not by object: Leftovers owns eligibility and the verbs for an abandoned copy
(land / abandon / remove / rescue), Storage owns measurement, roots, stores and unattributed bytes. The lead confirmed
it. What that changed here:

1. `disk.reclaim` now prunes **only** the shared package store, through pnpm's own prune. Whole-workspace reclaim left
   the plugin: `workspaces.remove` (the one operation that forgets and deletes a workspace, which refuses unintegrated
   work) is driven from one place, Leftovers, so two panels cannot disagree about what is eligible.
2. A thread row's only action is the read-only "Review in Leftovers" link: `page.panel.open { kind: 'leftovers',
   params: { path: <root path> } }`, and the reverse link names this panel with `{ path }` (read from `IslandParams`,
   the row is focused and sorted first).
3. Two internal seams, contributed under `whenLoaded`, so the Leftovers panel works without this plugin and this plugin
   works without it: `disk.sizes({ paths })` answers each real path's bytes from the last walk, with its age and whether
   it is estimated, and **null** for a path it did not measure (never 0); `disk.liveness({ path })` answers one
   fail-closed judgement — `in-use` (with the process that holds it, or the write that was too recent), `idle`, or
   `unknown`.

## 8c. The visual council (2026-12-07, three seats)

Judged on `apps/web/artifacts/scene-disk-populated-1280-dark.png` and `scene-disk-phone-390-dark.png` (the populated
Storage panel, dark, desktop and phone). Seats: DeepSeek 4.1 Flash (pixels), GPT Sol (pixels), Mistral Vibe (pixels in
round 3, the written description in the final round — the vibe CLI lost its attachment in one round and said so).

| Round                                                                                                                                         | Flash                                                 | Sol                       | Vibe                                    | Median  | What the seats named                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------- | --------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1                                                                                                                                             | 6                                                     | 6.5                       | 7                                       | **6.5** | phone rows balloon, an idle row said "reclaim once it is idle", the two-tone bar did not read as unique/shared, an unlabelled number, "288 h ago", accent meant both used and freeable, no legend                                                                                                                   |
| 2                                                                                                                                             | — (empty answer: the seat spent its budget reasoning) | 7                         | refused to score without its attachment | **7**   | phone prelude too long, badges and figures shift with width, mute contrast                                                                                                                                                                                                                                          |
| 3                                                                                                                                             | 7                                                     | — (its invocation failed) | 7                                       | **7**   | running row still showed a plain "reclaimable" number, phone footer stacked into two lines, the legend mixed two taxonomies, no visible used fill                                                                                                                                                                   |
| final                                                                                                                                         | 8                                                     | 8                         | 8                                       | **8**   | ship; only nits left (row rhythm and micro-label contrast at 390 px, a compact sort menu on a phone)                                                                                                                                                                                                                |
| after the Leftovers split (3 image seats: Flash mathias, Flash alex, Sol)                                                                     | 8                                                     | 7 (alex) / 7 (Sol)        | —                                       | **7**   | row bars imply parity across rows because each is drawn to its own ratio; the volume bar needs used/free/threshold text, not a bare tick; repeated "Review in Leftovers…" is noisy on a phone; status chips read as pills; the below-warning state should be louder                                                 |
| after the first fix pass (shared-max bars, labelled volume bar with a loud under-floor line, quiet row link, plain status, caveat disclosure) | 8                                                     | 7 (alex) / 7 (Sol)        | —                                       | **7**   | phone controls read small to two seats, "Review in Leftovers…" truncated at 390 px, "Preview prune…" read disabled, “unconfirmed” used the reclaimable accent                                                                                                                                                       |
| after the second fix pass (short "Leftovers" label, enabled-tone prune, striped unconfirmed fill, no `!important`)                            | 8.5                                                   | 8 (alex) / 7 (Sol)        | —                                       | **8**   | mathias ships; nits left: "walk just now" jargon, the floor marker on the volume bar, and (alex/Sol) phone rows reading crowded. Targets measured in the DOM at 44 px for every control, so the "~34 px" reads were a perception of the small label inside a 44 px box; the recipe's phone rule is what produces it |

Fixes applied between rounds, in the seats' order of impact: one honest state model ("after turn", "· unknown", each
blocked row naming what its state means), one footer line with the actions right-aligned, the used fill visible again
and accent reserved for reclaimable, the two-tone legend trimmed to two swatches, labelled tabular figures
("2.4 GB reclaimable" / "3.1 GB total"), durations in days past 48 h, and a shorter caveat. Left as deliberate: the
phone sort row keeps three buttons (the header already wraps them) and the bars stay 6 px (a data-dense list, not a
chart). Median **8/8/8** = 8 on the first cut, 8/7/7 twice after the Leftovers split, and **8.5/8/7 = 8** on the final pass, where the
row link shortened to "Leftovers", the store action took the enabled tone, unconfirmed bytes got a striped quieter fill,
and the redundant `!important` height class was removed: the button recipe already lifts every control to 44 px on a phone,
measured in the scene DOM (`activeSort 97x44, inactiveSort 52x44, rescan 67x44, breakdown 91x44, review 56x44, prune 121x44`).

## 9. Decision and next step

Recorded as `CANDIDATE` in [plans/work/README.md](../../plans/work/README.md) row 27 and as VISION line 30 in section 5.
Go received 2026-12-07 22:1x: declared roots only, the existing human-only approval path, Linux/btrfs labelled, the walk
measured on the real 152 workspaces into `bench/disk-walk`, and the panel held to a visual council median ≥ 8.

Phase 2 scope, in build order (each with the test that fails first):

1. **The walk and the accounting** (`plugins/disk/src/walk.ts`): roles (`checkout`, `dependencies`, `scratch`,
   `artifacts`), holder sets for multiply-linked inodes, order-independent unique/shared, set-level reclaimable, allocated
   blocks with a logical fallback, incremental reuse by directory stamp plus a periodic reconcile, and the per-root
   snapshot. Tests: two hard-linked roots, a clone marked estimated, sparse file, roles, an unchanged rescan reuses.
2. **Liveness and preview** (`disk.preview`, `disk.reclaim`): fail-closed protection (running turn, supervised process
   cwd, write window, unknown owner), the receipt with rebuild cost and skipped reasons, the human-only gate,
   separate store flow, execution-time revalidation with owner markers, and the measured-after delta.
3. **The warning** (`disk.lowSpace` through `notify.publish`): one notice per crossing per day, the recovery resolve, the
   re-arm, and the empty/error states when no notifier is loaded.
4. **The panel** (panel kind `disk` + Settings › Storage): 1280 and 390 with realistic data (threads, a blocked row, a
   shared store, an unattributed bucket, a scan in progress), then the visual council (median ≥ 8) next to Docker
   Desktop's disk usage and DaisyDisk's tray, before the tip is sent.
5. **`disk.headroom` and the ledger**: the pre-flight check and the promised-vs-measured table behind it.

Sources: [DaisyDisk hard links and clones](https://daisydiskapp.com/guide/4/en/HardLinks/),
[DaisyDisk on Wikipedia](https://en.wikipedia.org/wiki/DaisyDisk), [GrandPerspective](https://grandperspective.org/),
[pnpm store](https://pnpm.io/cli/store), [`docker system df`](https://docs.docker.com/reference/cli/docker/system/df/),
[npkill](https://github.com/voidcosmos/npkill), [Xcode DerivedData cleanup](https://1dot.ai/blog/clean-xcode-cache-mac),
[dust/ncdu comparison](https://cleanwithcrumb.com/blog/dust-vs-du-vs-ncdu-mac/), the X post
(https://x.com/blixt/status/2129704931003383841). Unverified: Docker Desktop's alerting behaviour, macOS Storage
"Developer" category contents, and the exact `pnpm store prune` freed-total on this machine (phase 2 measures it).
