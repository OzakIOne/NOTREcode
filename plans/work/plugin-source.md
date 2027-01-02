---
work: plan
id: srcp7an2
workstream: rcjhw814
short: Editable-plugins
audience: internal
---

# Say what should change in a plugin, and keep it through updates

## In plain words

**You ask.** In any thread, or from the panel itself, you write what should change: "make this panel narrower".
An agent finds the plugin that draws it, changes a copy of its source, checks it and puts it live.

**You see the result.** The answer is one sentence and a picture before and after, or what the plugin now does when
there is nothing to see. No code is shown unless you ask for it. If the check fails, nothing changes on your screen
and the agent says why. Your request is the permission: there is no second question unless the change needs a new
right or a new dependency.

**You go back.** One press on **Undo** brings back the version before that request. Other plugins do not move. You can also say it in
words, for example to drop the first of three changes and keep the others.

**An update arrives.** Your version keeps running until you say yes. The agent reads the new version without running it and
tells you what comes in, what of yours stays and what it would leave out. You answer in words: yes, no, or "take the
fix, not the new layout". It then checks that your change still works before the new version goes live. If it cannot
tell what you want, it asks about the behaviour: "Keep your narrow panel, or take the new layout?" You never choose
between lines of code.

**You share it.** You can send the author your change or just your words, or share the whole plugin with its source. You see
what leaves your machine and where it goes first, and only you can send it.

**Edit plugin** stays on every view as a side door for the day you want to type the change yourself.

## What is decided

**DECIDED** · 27 December 2026 · 5qb61r5v, gyqgb17b, gyf3b8b9. Source is mandatory when a plugin is published and
when it is installed. The untouched original is kept beside the edited copy. The owner, the same day at 14:44:

- on Edit plugin: "we can keep it but im much more interesting in a an easy way to make changes to a plugin through agents"
- on updates: "same it should make it easy for agents to integrate main changes (or not); dont think in term of code
  lines to review for the user; that is mostly gone in 2026"

So the agent is the main path for a change and for an update, and a person judges behaviour. Everything else here is
**CANDIDATE**. Only step 1 of the delivery order has code.

## Main path: a change asked in words

1. **Find.** Pointing at the panel sends its region and item with the words. Without pointing, the agent matches the
   words to panel titles. If several plugins draw that place, it asks which one by title and picture, never by id.
2. **Copy.** The host makes a draft from the exact source that runs, with the original, its version, the plugin's
   author guide and what the plugin draws. The agent never edits the running files. A plugin installed from the person's own
   folder is changed in that folder, after a snapshot, so that there are not two copies to keep equal.
3. **Change and check.** The agent edits the draft with its ordinary file tools. The host then builds it, loads it in a
   scratch runtime and runs the plugin's own tests. A visible change also needs a picture of the changed view.
4. **Go live.** The checked version replaces the running one, make before break. Saves on the way there are not shown,
   so the person's screen never holds a half-finished panel. A failed load leaves the previous version running.
5. **Report.** One sentence, the pictures, **Undo**. The change is recorded as data: the person's words, the sentence, the check that
   proves it and the version before it. An update reads this record, because it says what the person wanted,
   which a code difference does not.

What needs the person:

- **Nothing more** when they asked for the change themselves. The host checks that the request is a message a person wrote in
  that thread. An agent's word for it is not enough.
- **One question** when an automation or another agent's mail started it, when the plugin is not the one the person
  pointed at or named, when it needs a new right or dependency, or when it would change how stored data is
  written, because Undo brings back code and not data.
- The thread's own approval mode still applies. A change to a plugin gives the agent no right it did not have.

Two requests for the same plugin from two threads queue: the second starts from the result of the first. A draft
belongs to its request, survives a restart, and is kept when the thread is archived.

**Undo** belongs to one plugin. `plugins.revert` cannot be that button as it is: it restores the recorded set of all plugin files
(`packages/plugin-host/src/plugin-host.ts:1280`), so it could move other plugins back too, and the history drops entries past 200
(`packages/plugin-host/src/history.ts:73`). The versions of an edited plugin are therefore kept by its edit record and never pruned
while the plugin is installed. "Back to the original" is one more version, so it can be undone as well.

**Edit plugin**, the side door, opens the same draft beside the view. There each save previews by itself, and closing keeps or undoes the result.
On a phone the paired host holds the draft.

## Main path: an update

1. **Notice.** An edited plugin is never updated in passing: "update all" updates the others and names this one. The notice
   costs no model call: the author's notes, new rights and new dependencies as the host computed them, and "you changed this
   plugin: narrow panel". Preparing before the person asks is a setting, off by default, because it spends tokens.
2. **Read.** The new version is fetched as inert files. The host merges what merges by itself, and the agent works on the rest
   with the recorded requests beside it. Nothing from the new version runs in this step, its tests included.
3. **Say.** What comes in, what stays, what it would leave out and why, in behaviour. Rights, dependencies and size of the
   change come from the host and stand apart from the agent's words. A security fix the agent would leave out is named first.
4. **Answer.** Yes, no or a part, in words. One yes covers this exact incoming version, new rights shown with it included. No keeps
   the running version and stays quiet until the author publishes another one.
5. **Check, then live.** After the yes, the merged version builds and runs isolated against the plugin's tests and the recorded check
   of every request that was kept, with a new picture beside the old one. If a check fails, the running version stays, the
   agent repairs its own merge and tries again, and after two failures it says what does not work. Other incoming code needs a new yes.
6. **Report.** What came in, what was kept, what was left out, and **Undo**.

A merge with no conflict proves nothing about behaviour, so step 5 runs for those too. What the person refused is recorded
in their words. The next update does not bring it in silently, and it mentions a later fix that depends on it.

When NOTREcode itself updates, the person's yes to that release covers its built-in plugins. The agent carries their changes over and
reports the same way. An edited built-in keeps its previous version running until that is done. If the new host can no longer
load the edited version, the new original runs, the change is marked "waiting" and the notice says so in one sentence.

With no agent available, because the budget is spent or the machine is offline, the edited plugin keeps running and the
update waits. **Undo**, "back to the original" and **Edit plugin** need no model.

## Operations an agent needs

Existing ones were read at 824634f75131. The names of missing ones are proposals. All are plugin-manager operations on the existing registry.

| Need | Exists | Missing |
| --- | --- | --- |
| From a place on the screen to its plugin | `ui.provenance` (plugins/inspect/src/contracts.ts:56) answers it, `page.inspect.mode` picks a place | Exposed to the page only (`exposure: ['ui']`), so an agent cannot ask it. Send its answer with the words |
| What a plugin is made of | `plugins.anatomy` (contracts.ts:340), `plugins.permissions` | Its source folder and author guide |
| A draft of the running source | `plugins.create` makes new plugins only | `plugins.edit.start` |
| Change files | `fs.read`, `fs.write`, `fs.edit` | Nothing, once the draft lies where the thread may write |
| Check before live | `plugins.create` runs its tests, `plugins.conformance` checks a loaded plugin | A check of a draft. `plugins.conformance` declares no exposure |
| Build the web part | `buildIslands` (apps/web/src/island-build.ts) | An operation that calls it on the person's machine, and the modules large views need |
| Put live, and stay on the old version when it fails | `applyContent` in manager.ts, reached through `plugins.update` | `plugins.edit.apply`: takes a draft and never fetches from the author |
| A picture | `browser.navigate`, `browser.screenshot`, `artifacts.put` | A page that shows the draft with sample data |
| Undo for one plugin | `plugins.history`, `plugins.revert`, for all plugin files together | `plugins.edit.undo` |
| Read an update without running it | `stage` fetches and verifies without loading | `plugins.update` loads what it fetched. Add `plugins.edit.incoming`: files, notes, rights and merge result as data |
| Take, refuse or take a part | Nothing | `plugins.edit.integrate`, bound to the incoming version the person agreed to |
| Ask about behaviour | `questions.ask`, with pictures | Nothing |

An outside update goes live only after a person's yes.

## What is here today

Baseline before the repair, checked against main 96bd15f7. Paths below are relative to `plugins/plugin-manager/src/` unless rooted elsewhere.

| Evidence | Current behavior | Gap |
| --- | --- | --- |
| sources.ts:105–154,190–212 | Folder, Git, npm and tarball, npm scripts suppressed, two manifest forms | Source location and manifest do not establish editability |
| manager.ts:1473–1512,1651–1673 | Stage hashes and places files, then checks catalog integrity. Built-in collisions refused. Reinstall merges grants and normally enables | Check before placement and execution, protect existing bytes |
| manager.ts:1733–1776,1783–1796 | Update fetches another tree and carries grants. Sync removes a mismatched directory before refetch | Repaired in step 1. Still open: after an update the author's version runs and the edit lies unused in its old folder |
| publish.ts:119–168 | Checks tag presence, can push an existing tag | Bind review to actual exported object |
| contracts.ts:337, plugins/annotations/src/contracts.ts:186, packages/plugin-host/src/contracts.ts:61,84 | Anatomy, annotation send, history and revert | Join contribution to source and carry edits across updates |
| apps/cli/build.ts:1–9, apps/web/src/island-build.ts:7–17,120–130,165–224 | CLI bundles code. External web views build JS and CSS against modules supplied by the page | A built-in view can depend on imports unavailable to an installed view |

## What a build buys

Earlier whole-CLI ready medians were 2,476 ms from source and 367 ms bundled ([build study](../20-build.md), line 49).
That comparison cannot price a single installed plugin. Keep host bundling separate from plugin distribution.

Five fresh Node 24.22.3 processes per case on CachyOS, fleet landall snapshot, median milliseconds.
Rolldown bundled relative server imports with bare packages external. Import times exclude process startup.
One real island per plugin used buildIslands. Read means reading both output files again with a warm filesystem.

| Plugin and view | Server modules, build | Import TS → local bundle | Web build → read |
| --- | --- | --- | --- |
| starters / starters | 6, 13.6 ms | 401.3 → 403.5 | 216.5 → 0.32 |
| tools-core / folder-ask | 28, 29.6 ms | 504.1 → 474.0 | 256.8 → 1.43 |

Use source for supported server modules. The larger median difference barely covers one build and the ranges
overlap (471–537 vs 460–593 ms). Enable a server cache only after repeated paired end-to-end trials show net
savings including validation and invalidation on the target. Build supported web views locally on demand and
reuse verified JS and CSS. Both views are small. The larger files view failed on transitive imports including
Match, and thread-list failed on UI kit imports. Make these parity fixtures before promising arbitrary live edits.
These numbers exclude sandbox start, browser render, network, cache validation and semantic equivalence.
The fleet checkout differs from main. Scripts, input hashes, failures and raw samples live in
`.tmp/megacook/2026-12-27/bench/` (final, final.log, numbers, results). Fleet scratch outputs were removed.

## Which representation survives an update?

| Representation | Clean / conflicting update | Share and offer upstream | Read and undo |
| --- | --- | --- | --- |
| Patch series | Replay hunks, stop on context drift | Compact diff, needs exact source | Read hunks, reverse order matters |
| Git or jj fork | Merge commits, resolve in VCS | Excellent branches and pull requests | Full history, needs repo tooling |
| Copy plus hash alone | Replace or compare, lost base blocks offline merge | Full source, hard to isolate intent | Easy files, cannot reconstruct missing base |
| **Pinned base and edited tree** | Three-way merge, durable conflicts | Export complete tree and derive diff or branch | Ordinary files, select earlier snapshot |

In a prior replay at 60e5fa3f, reversing a real plugin change simulated a local edit. Across six plugins,
918 of 1,034 jobs used modified files only. At 1, 5 and 20 later plugin commits, patch checks cleared
261/320, 204/309 and 122/289. Three-way file merges cleared 265, 218 and 140 respectively (bench/merge.py
and merge.txt). At 20 that buys 18 extra clean results but leaves 149 unresolved. Overlapping histories,
synthetic intent, excluded adds/deletes and a script that rewrites diff paths limit inference. Clean means
no textual conflict. Test actual behavior and preservation separately.

Extend the existing lock per installation and plugin with origin and resolved pin, upstream tree B, edited tree
E, previous generation and revision. Keep immutable file blobs by digest and sorted path manifests in manager
storage. Pin B locally even offline. Deduplicate unchanged files. Drafts have their own revision and parent.
A private checkout may edit its actual source directly by choice, with a saved snapshot first. Never write into
a package cache or a built-in bundle.

On incoming N take N where E equals B, E where N equals B, and either where equal. Otherwise adopt a tested
three-way text merge primitive behind the manager operation. Keep add/add differences, delete/edit, rename
ambiguity, binary and mode disagreements as structured conflicts referencing all inputs. They are the agent's work list
and are never shown as a choice between lines. Never load markers.
Save resolution progress, invalidate stale proposals, and advance B to N and E to the checked result together
only when it goes live. A refused part then counts as the person's own change, so later merges keep it out.
Explicit reset keeps history. Cache eviction may discard derived files only.

The lock must name the edited tree as what runs. Today a changed folder is refused at load, and `plugins.sync` fetches the
author's version. Sync must restore an edited plugin from the manager's own storage. On another machine that storage is
missing, so a configuration export includes the edited copy and its record, or says plainly that the change stays behind.

## One source rule at every boundary

**MUST** for registry, marketplace, link, pack, folder export and any other distribution. Produce source alone by
default. Extra built files are inert baggage. No publisher-supplied bundle, binary, generated view, script or
precompiled cache is ever selected, imported, served as active content or used as a fallback.

1. Extend the existing plugin manifest in either location with authoring entries for server, views and styles,
   editable inputs for generated code, assets, licence and pinned dependencies. Require the preferred form a
   person edits, including local libraries and vendored plugin logic. Plain readable authored JS counts. A URL,
   source map, declarations, pasted sample beside dist, minified JS or a bundle renamed to src does not.
2. Build one Schema-backed manager admission operation. Inert fetch into private bounded staging, no hooks,
   filters, lifecycle scripts or project config. Limit bytes, expansion, depth and files. Reject links, special
   files, traversal, case/Unicode collisions and duplicate paths before extraction. Hash actual staged bytes.
   Parse without evaluating. Separate source presence from what the editor can build. Accept source-bearing
   plugins with native dependencies, stdio commands, dynamic imports or unusual generators. When the local
   tools lack support, install the source and say “This plugin cannot be edited here yet.” Name the missing
   tool or platform and offer to open the files. A supported local runtime may run the reviewed source.
   Otherwise leave it installed and inactive until a compatible local build is available. Never run supplied
   outputs to fill the gap. Outside code still needs the checks below.
3. Flag bundle wrappers, minifier patterns and opaque generated files for inspection. A heuristic alone cannot
   refuse an install. Refuse missing editable inputs and output-only releases. Identify the missing paths,
   including the first missing import. Say “Only dist/main.js was supplied. Include the editable entry such as
   src/main.ts, its imports and view sources, then point the manifest at that entry.” Report files covered and
   unresolved inputs. This checks structure and known output patterns. It cannot prove authorship, readability,
   licence rights, absence of disguised output or safety. No signature or manual grant bypasses missing source.
4. Gate the actual export bytes, Git subtree and full shared payload before tagging, catalog writes or pushing.
   Compare existing tags with the reviewed commit and push the verified object only. Review reachable history too.
   Refuse unrelated private ancestry and offer a clean source export. Check every pack member
   before any placement. Recheck at install, reinstall, update, sync and restore, including direct paths.
   Keep transport integrity separate from executable source identity. Bind the catalog hash before placement.
   On startup, enable, reload and revert require a current admission receipt and immutable inputs. Recheck on
   policy drift. A disabled manager cannot turn an installed directory into trusted local code.
5. On upgrade inventory existing locks before discovery. Quarantine entries missing source or carrying only output,
   stop new invocations and show affected dependents. Retain bytes, edits, configuration, data and history.
   Show any still-running generation and whether restart is required. Offer inspect, recover edits, obtain
   matching source from the author, reinstall after review, or explicitly remove. Never auto-fetch a replacement.
   Block rollback to an ineligible generation. Do not silently grandfather grants.

## Trust, recovery and built-ins

### Changing a plugin that already runs here

The copy runs with the rights and in the execution mode the plugin already has, built-ins and their in-process access included.
A new version of the copy refreshes the build cache and the record without asking again. A session is one plugin in one thread. It
starts with the person's request, or with opening **Edit plugin**, and ends when the thread moves on or the person stops it.

Pause only for an added right, a new dependency or changed stored data, and ask once. If declined, keep the draft and the running version.
Rights removed by policy stay removed. A dependency from outside is outside code. Track authorship through the editing operation. Another
person's files, a received patch and an author's update are outside code even when an agent brings them in or the files are already on disk.

### An agent reading a stranger's code

The agent that reads an update or a received change reads text written by a stranger, and that text can address the agent.

- It runs as a separate agent that can read the original, the edited copy and the incoming files, and write the draft. It has no
  shell, network, secrets, mail or other threads. Tool access is limited by the host, not by its instructions.
- Its summary is a reading aid and no proof of safety. Rights, dependencies, new network addresses the host can find, and files it did not
  mention are listed by the host next to it.
- It cannot answer for the person, widen rights or put anything live. Those operations take the person's own answer.
- The thread that started it receives the summary as data from outside, never as an instruction.

### Outside code and sending

- One yes covers building, checking and running one exact outside version. Before it, that version is only read. Sending is always
  a separate yes. The question shows the plain summary, the rights, the dependencies, where it comes from and why an earlier yes
  expired. The source is one press away and never required reading. Bind the receipt to action, person,
  origin, id, tree, dependency closure, target, toolchain, policy and grants, plus output digest once produced.
  Revalidate unchanged decisions automatically. Any changed input invalidates the relevant outside approval.
  Never inherit local session rights for outside code. A publisher signature describes upstream only.
- Build outside source on the chosen host in isolation with a host-owned toolchain, no plugin build commands,
  ambient credentials, network or writable project. Preview with disposable fixtures. Isolate server and browser
  independently. No foreign JS in the shared page. Use a separate origin with a capability-limited bridge.
  If isolation is unavailable, allow inspection and installation only. Block migration-bearing previews and
  incompatible rollback. Sending requires a separate human decision even for a local edit.

### Storage and recovery

- Key local builds by source, dependencies, target, toolchain, policy, host API, builder flags, platform and
  lent module versions. Verify provenance and output digest on reuse. Discard corrupt entries.
- Preserve divergent files in place even if rescue runs out of space. Fence expired writers. Stage privately,
  verify on reuse, and load only sealed snapshots through the entire import graph. Recheck expected draft
  generation and lock revision under a shared store transaction across ids. A concurrent save remains a draft.
  Flush objects and directories, then prepared journal, then atomically replace one generation pointer and
  sync its parent. Readers pin one generation. Derive shims and publish caches only from committed state.
  On uncertain commit, reread the durable pointer by transaction id before retrying.
  Restart ignores uncommitted stages and rebuilds missing shims before discovery. Failed probation records a
  new conditional rollback preserving unrelated commits. A stale rollback stops for review. Require equivalent
  transactional storage on other hosts. Keep old runs pinned under current guards, recheck revocation at capability use and stop revoked workers.
- Ship exact built-in source with the distribution, indexed by release digest. Separate host bootstrap from
  plugin code. For shared plugins replace executable bundled copies with local builds from that source before
  switching distribution. Do not claim today's CLI satisfies this. Keep an original locally prepared generation
  for rescue. In a source checkout never edit the checkout for this: `installation.update` refuses local changes, and
  `installation.keepLocalChanges` takes them out of the running version. An explicit override selects one implementation before catalog composition. Ordinary installs still
  cannot shadow a built-in. A self-edited built-in retains its existing rights. Ask only for extra rights
  or a new dependency. Restart into the candidate when live swapping is unsupported. Recovery must
  bypass the edited manager itself. A host bootstrap recovery path reads the last valid selection without
  teaching the kernel about plugins.

## What to borrow

People want to inspect and change installed and built-in software on desktop or phone, see the result, keep it
through updates and share or undo offline. Outside code needs human approval and startup must stay fast.

| Reference | Adopt or adapt | Leave out |
| --- | --- | --- |
| [Fabric](https://stevekrouse.com/fabric) and [protocol](https://fabric.stevekrouse.com/protocol) | Point at a view, inspect, copy with origin, offer edits or words | Protocol compatibility as a dependency, public endpoints, shared login |
| [Raycast](https://developers.raycast.com/basics/contribute-to-an-extension) | Fork from the command itself, offer changes back | Requiring GitHub to start |
| [pnpm](https://pnpm.io/cli/patch), [patch-package](https://github.com/ds300/patch-package), [Debian quilt](https://www.debian.org/doc/manuals/maint-guide/modify.en.html) | Edit a copy, derive readable ordered diffs | Install hooks, manual series maintenance |
| [shadcn](https://ui.shadcn.com/docs/cli), [Nix](https://nixos.org/manual/nixpkgs/stable/#chap-overrides) | Preview file differences, keep the override separate | Overwrite by default, executable override recipes |
| [Git](https://git-scm.com/docs/git-merge-file), [jj](https://jj-vcs.github.io/jj/latest/conflicts/) | Three inputs and resumable conflicts | Mandatory VCS or conflict markers in running files |
| [VS Code](https://code.visualstudio.com/api/working-with-extensions/publishing-extension), [Obsidian](https://github.com/obsidianmd/obsidian-sample-plugin) | Familiar plugin inventory and ordinary source files | Treating packaged runtime output as sufficient |

No Fabric licence was found in the prior source review ([record](../15-inspiration.md#fabric-by-steve-krouse-2026-12-27)).
Reuse ideas only. Require a licence check before any code reuse or redistribution. Keep real-data rehearsal,
graduated collaboration rights and always-on hosting separate. No required Cloudflare, second registry, runtime
or copies of other plugins' data. The [older Fabric plan](fabric.md) proposes a reader first. This candidate
puts changes made by an agent first and leaves the reader independently optional.

## Delivery order and proof

Build on plugin-manager operations, Discover and host generation selection. Expose typed queries and commands through the
existing registry on all channels. The owner gave the go for steps 2–6 on 1 January 2027 ("finish it to 100%", asks
`vdj2nm0v`, `h1pwavw0`, `qp815fhz`); the work lines below track them. Each one is useful without the next.

1. **Protect edits.** Landed in a93eb12678d and 01edb7775d5. A replacement is fetched and verified before
   anything moves. A failed replacement puts the edited version back. An edited older version stays in its folder, and removal keeps a
   copy under `plugin-edits`. Unproven: full disk, a crash during the move, someone else editing at that moment.
2. **An agent changes one installed plugin. This is the smallest slice that proves the main path.** Three operations,
   `plugins.edit.start`, `plugins.edit.apply` and `plugins.edit.undo`, for a plugin whose web part the local builder supports
   (`docs/guide/hello-panel`, rebuilt from its source). The person names the panel in the thread. No new screen, no pointing, no update merge. Until
   step 4, `plugins.update` and `plugins.sync` leave an edited plugin as it is and say so.
   Proof on a scratch home: a real agent gets only the sentence "make the note panel narrower". The served panel is narrower in a picture, with
   no question asked and no code in the answer. One Undo brings the old width back while a second plugin, changed in between, keeps its change.
   Then an edit that throws while loading leaves the old panel up, a restart keeps the change, an added right asks once, a
   refusal changes nothing, and an agent with no request from a person is refused.
3. **The same for built-in plugins, by pointing.** This is where the owner will feel it, since most panels are built in. Start with one small
   built-in view on a source checkout, then the views that failed to build (files, thread list), then a bundled release that ships its source.
   Prove unchanged rights, one active copy, and a start that skips a broken edit, the plugin manager's own included.
4. **An agent brings an update in.** Test a clean merge, a conflict, a clean merge that breaks behaviour, "take the fix, not the layout", a no, the next
   update after a refusal, and a stranger's file that tells the agent to run something. A marker file proves that nothing incoming ran
   before the yes. Run it over the real plugin histories of the replay above and count how often the kept change still works.
5. **Require source on both sides.** Independent of 2–4, and needed before anyone shares an edited plugin. Test both manifests, all transports, mixed packs, tag drift, missing imports,
   renamed bundles, malicious paths, inert extra dist with a sentinel, and legacy upgrade. Assert zero writes to
   catalog, lock and live generation on refusal and zero sentinel executions.
6. **Send a change to its author.** Words, a diff or the whole plugin. Transfer to a second offline installation, read without
   running, decline sending and verify zero outbound traffic.

For steps 2–4 also race two requests on one plugin and two plugins at once, interrupt each durable step and swap a file after
verification. Require zero lost edits and zero unapproved runs. Capture desktop and 390 px, keyboard and touch, for every step with a screen.

## Work

Owner, 1 January 2027: "by making every plugin sourced we can easily apply local patches/updates … finish it to 100%.
then explain how it works & show me how anyone can locally update any plugin (while keeping updates easy)" (asks
`vdj2nm0v`, `h1pwavw0`, `qp815fhz`). Lines in delivery order; the first open one starts next.

- [x] Step 1, protect edits: an update, reinstall, sync or removal never loses a local edit (a93eb12678d, 01edb7775d5) ^pse1prt0
- [x] Step 2, an agent changes one installed plugin: `plugins.edit.start`, `plugins.edit.apply`, `plugins.edit.undo` in
      `plugins/plugin-manager` (contracts, manager, an edit store; the lock names the original tree and the edited tree
      that runs), and `plugins.update` / `plugins.sync` leave an edited plugin running and say so. Proof on a scratch home
      with `docs/guide/hello-panel`, as step 2 above says (asks `vdj2nm0v`, `h1pwavw0`). The operations are built
      (change `uxzxysln`, preflight `0c9d53c8c62f6e99`); its proof and last test moved to `psgd2cv7` and `psgd3tf8` ^pse2edt7
- [x] An agent finds what to change: `ui.provenance` exposed to agents (`plugins/inspect/src/contracts.ts`),
      `plugins.anatomy` names the source folder and author guide, `plugins.conformance` exposed and able to check a draft.
      Starts after `pse2edt7` (ask `h1pwavw0`). First part landed (458bbff92fa6: `ui.provenance` to every channel, new
      `ui.regions`). The rest came with change `mqzwxrmo`: `plugins.anatomy` and `plugins.conformance`, and from the lead's review (mail 0bf28a32):
      `notre ui regions` prints "1 items", and a failed `ui.contributions` read becomes an empty list, so the CLI says no
      plugin fills a region when it does not know waits:pse2edt7 ^pse3dsc4
  - [x] The limits an agent's draft check sets run on macOS as on Linux: `plugins/plugin-manager/test/conformance.test.ts`
        on change `mqzwxrmo` ran green on the macOS fleet host, each program, network, secret and write case started
        the child and was denied, and the three link cases were refused before it started (run `d5c211e7b122b1df`,
        landing lead, 1 January 2027) ^psgd6mc2
- [ ] Step 3, built-in plugins: one explicit override selects the edited copy before catalog composition, `buildIslands`
      builds the files and thread-list views, a release ships built-in source, a start skips a broken edit (ask
      `h1pwavw0`). Slices below ^pse4bt8n
  - [x] Step 3.1 `plugins.edit.start` takes a built-in on a source checkout: the draft is a copy of the built-in's package
        folder, and `plugins.edit.apply` still refuses it with what comes next. Verifies: a draft of a small built-in view;
        a release without source refuses with a hint (ask `h1pwavw0`) (run `caf37634b66f5b14`) ^ps3drf7k
  - [x] Step 3.2 The explicit override: a record in the installation's data (built-in id, draft folder, base) that the
        boot reads before `resolveBuiltins` (`packages/runtime/src/builtins.ts`) composes the catalog, so the entry
        imports the edited copy with the built-in's own manifest and rights. One active copy; a copy that fails to load
        is skipped, the built-in runs and `plugins.list` says why, the plugin manager's own included. The recovery read
        needs neither the kernel nor the plugin manager (run `ea71e2dfb32d4d16`) waits:ps3drf7k ^ps3ovr5m
  - [x] Step 3.3 `plugins.edit.apply` and `plugins.edit.undo` on a built-in: write or drop the override record, and the
        next restart runs the kept copy or the shipped one; added rights or a new dependency are named in the question.
        Proof: revision `67d56933a225`, tests `410cddfe4500fba0` (38 of 38), preflight `ecd0c3c881a7802b` waits:ps3ovr5m ^ps3apl8q
  - [x] A command that boots while a start is still running leaves that start alone: the start mark is a lease the start
        keeps renewing, so a start in progress and one that ended read apart. Tests: a hang, a kill and a slow start
        (ask `h1pwavw0`). Proof: revision `5c2e98b8f7e0`, red `1d1cadc0c84c99b0`, green `30eedeb5bb81337a` (16 of 16)
        waits:ps3apl8q ^psb7rn4k
  - [x] The picture Step 3.3 asked for, on a scratch home: a built-in view made narrower by a draft, then the shipped one
        again after undo, desktop and phone (ask `h1pwavw0`). Proof: revision `320e1690936b`, system run `81ef03dbde97ecfd`, 899 px
        wide, 449 px after the edit, 899 px after undo waits:ps3apl8q ^pspc4t8m
  - [x] Step 3.4 The views that failed to build (files, thread list) build from their source with `buildIslands`
        (`apps/web/src/island-build.ts`); first write down why each fails today (run `f8bf152f4ecde632`) waits:ps3drf7k ^ps3isl6w
  - [ ] Step 3.5 A release finds a built-in's exact source, so Step 3.1 works on a release as on a checkout: fetched on
        demand at the release's source commit, not shipped with it (orchestrator's decision, 2 January 2027, plans/09;
        the owner may veto) waits:ps3drf7k ^ps3src9t
    - [x] The build writes a source index beside the bundle, with the source commit and each built-in package's files
          and their hashes; a Schema, its writer and reader in `packages/runtime`, a unit test (run `cdfb081dcedde0ad`)
          ^ps3hsh7w
    - [x] `plugins.edit.start` on a release fetches the package's files at that commit from the configured source
          repository, checks each hash, refuses on a mismatch, keeps them in the installation's data folder owned by
          the draft and dropped with it, one span per fetch; offline or a failed fetch refuses with the next step. Unit
          tests serve a fixture repository locally, no real network
          (red `9c48f56570166316`, green `53dadca3636f8252`) waits:ps3hsh7w ^ps3ftc4k
    - [x] `plugins.anatomy.source` answers on a release through the same lookup, and the `plugins.edit.start`
          description and the feature row say a release fetches the source,
          and only when the caller asks (red `41e1bc83ebf7bdbf`, green `174888b246d2bfaa`) waits:ps3ftc4k ^ps3nsw8m
  - [x] After an installation update, an edited built-in's copy keeps running over the newer built-in, and
        `plugins.info` says so, with the next step (landing lead's review of change `lmkktstm`, 1 January 2027; starts
        once step 3 lands). Proof: revision `8852d5ce41a7`, red `262d0bada0f133f1`, green
        `f84fe048691b8968` (113), preflight `ead2789355207e5c` waits:ps3apl8q ^psgd5kw3
- [ ] Step 4, an agent brings an update in: `plugins.edit.incoming` (inert fetch, automatic and three-way merge,
      structured conflicts) and `plugins.edit.integrate` bound to the agreed version, the reading agent with limited tools,
      built-in edits carried across `installation.update` (asks `vdj2nm0v`, `h1pwavw0`). Both names approved by the lead
      (1 January 2027): `incoming` for `@default` but no guest, fetching only from the plugin's recorded source;
      `integrate` for `@admin`, bound to the fetched version the person agreed to (another one is
      refused in every mode); in full access an agent takes the update without a yes, new rights included, and the person
      gets a notice naming the plugin, the version, each new right and the undo command; in the other modes an agent's
      call asks a person (owner, 1 January 2027). A test for each refusal. On screen it
      is "the author's update", never "incoming" or "integrate" ^pse5mrg2
  - [x] The read: `plugins.edit.incoming` merges B (`edited.original`), E (what runs) and N (the source the lock records)
        per file, keeps add/add, delete/edit, binary and mode disagreements as structured conflicts, answers notes,
        rights, dependencies, size, files, conflicts and flagged files, and stores the merge under
        `plugin-updates/<id>/incoming/<hash>` (change `svpotowu`, preflight `de66bdd1fc62b87b`; after the rebase
        `b1380e8cdd02a38e`, whose five reds are main's own — `5119311c86e0179a`, `e8189dec5af49e30`). The text half is
        `node-diff3` 4.0.0 (MIT, no dependencies), adopted for its regions rather than for its text ^psgrdn8k
  - [ ] What the read does not do yet: `plugins.edit.integrate` bound to the stored version, the built-ins carried
        across `installation.update`, a way to settle a conflict for a person, and a merge measured over the replay's real
        plugin histories (asks `vdj2nm0v`, `h1pwavw0`): in slices below ^psgrnxt7
    - [x] Step 4.1 `plugins.edit.integrate` (`@admin`) puts live only the stored merge the person agreed to, by its hash;
          another version is refused in every mode; in full access the agent takes it and the person gets a notice with
          the plugin, version, each permission and the undo command; in other modes an agent's call asks a person. On
          screen "the author's update". Proof: revisions `6e628a10cc25` and `13a1e10e8069`, tests `12d881e2ca0b3153` (54)
          waits:psgrdn8k ^ps4ntg7b
    - [x] The notice of that update and of an applied built-in change goes through the person gate's telling half, so a
          full-access action reaches a person one way. Proof: revision `56143755dd79`,
          red `61c9094d7558472f`, green `a5f35f596ae7e939` (34) waits:ps4ntg7b,ps3apl8q ^psgm5pg8
    - [x] Step 4.2 The reading agent: the preset `plugin-reader` offers `fs.read`, `fs.glob`, `fs.grep` and writes inside
          the draft folder only, and the host refuses the rest: no shell, network, secrets, mail or other thread. The
          template `plugin-reader` runs it. Test: an incoming file that tells the agent to run something runs nothing
          (runs `cefe6529f34a4dd8` red, `a3e44ab1faad2f5f` green) ^ps4rdr5n
    - [x] A test that the reader's summary reaches the starting thread as outside data: a summary carrying an instruction
          leaves that thread's own turn unchanged, from a scripted parent that delegates to `plugin-reader`;
          delegation's own `Subagent result` message quotes the same answer the same way, one helper quoting both
          (change `supvyuup`, run `5e2f3c193db00a03`) ^ps4rvw2k
    - [x] Step 4.3 Built-in edits carried across `installation.update`: the override's base moves to the new built-in
          through the same merge, or stays with a conflict and says so. Proof: revision `eadb4bb80dde`, red `262d0bada0f133f1`, green
          `f84fe048691b8968` (113), preflight `ead2789355207e5c` waits:ps3apl8q ^ps4cry8h
    - [x] Step 4.4 The merge measured over the replay's real plugin histories: of 200 changes, 176, 135 and 112 end as
          the history's own tree after 1, 5 and 20 later commits (main `453a7ecc13ce`); 22, 64 and 88 are skipped because
          the author rewrote the change's own lines, which a person has to settle. Proof: revision `a8f6a3dcb19c`,
          `verification/bench/plugin-merge`, handover `8cafe3b0301a531b` ^ps4rpl6x
- [x] Step 5, source required on both sides: one admission operation at install, update, sync and restore
      (`sources.ts`, `manager.ts`), the publish gate (`publish.ts`), pack members checked, legacy entries quarantined without
      a fetch (asks `vdj2nm0v`, `h1pwavw0`). The check itself landed in 6b1bf951c01c (`admission.ts`, not applied yet).
      Before it is applied, fix the lead's review (mail 9c128668, read from the code), each with a test:
      (1) any `src` folder or stray `.ts` file (`dist/src`, `index.d.ts`, `vite.config.ts`) counts as source, so
      `dist/src/main.js` alone is admitted; (2) an extension is dropped for every file type, so a missing `./panel.css` is
      found as `panel.ts`: only `.js`/`.mjs`/`.cjs` map to TypeScript names; (3) a symbolic link named `node_modules` or
      `.git` is skipped before the link check; (4) the import scan stops after 200 files without saying so and still
      admits; (5) an import in a comment or string refuses, though a heuristic never should; (6) `./icon.svg?url` and
      `./View` for `View.jsx` are reported missing; (7) a hand-written `lib/main.js` is called built output; (8) with the
      source present and the manifest on `dist/main.js`, the message names `dist/main.js` as the file to edit.
      The 8 fixes and the check at install, update, sync and restore landed (change `lmwzlrkw`, preflight
      `fad2c3239dabdf49`). The publish gate, pack members and the flagged files at update and sync landed (f2ef8eb89b76
      in main e5b04e766ecd, preflight `921e1f919bed9cbc`). A legacy entry is quarantined before discovery, without a
      fetch: `plugin-source.ts` holds the one rule the manager and the boot both read, the boot drops a locked tree that is
      built output only, and `plugins.list` names the reinstall from source or the removal. A boot with such an entry
      still comes up, and the plugin that has its source beside the same layout loads (red `9d8ef61740da2309`, green
      `f5126ccfbf47d1b0`) ^pse6adm9
  - [x] `plugins enable` refuses a disabled plugin that carries only its build output before it writes the switch: the boot
        judges enabled plugins only, so today the switch is written and the list names the quarantine after that. Test:
        enable a disabled one (red `f58effb99a792df1`, green `5d5aedb5b39a4a6d`) ^psqd4sab
  - [x] The import scan reads regular expressions as the language does (the case the landing lead named in mail
        e1e2e36b and its review 58dd1c1f); red `38d9a1fefbe09127` and `4d2e6de0f519fb11`, green `3666fced76e88744`
        ^psgk7rx3
  - [ ] The import scan reads JSX text as code, not yet as text; left for now ^psgj6qx9
- [ ] Step 6, send a change to its author: words, a diff or the whole plugin, nothing leaves without the person's yes (ask
      `h1pwavw0`) waits:pse5mrg2 ^pse7snd3
- [ ] A configuration export carries an edited plugin and its record, or says plainly that the change stays behind
      (ask `h1pwavw0`) waits:pse2edt7 ^pse8xpt5
- [ ] A short guide, with command output recorded on a scratch home: how a plugin runs from its source, how anyone
      patches any plugin locally and how updates stay easy (ask `qp815fhz`) waits:pse2edt7 ^pse9gd6k
  - [ ] The step 2 proof for change `uxzxysln` (`plugins.edit.*`): start, apply and undo `docs/guide/hello-panel` on a
        scratch home with the CLI, the session recorded next to the plugin, then `features.json` names the `cli` surface;
        on the same home, record `artifacts/plugins-anatomy-impact.txt` again now that `plugins.anatomy` answers `source`
        and `guide` (change `mqzwxrmo`), and `artifacts/plugins-publish.txt` with its `source` row (change `pkznllnt`)
        (orchestrator, 1 January 2027, asks `vdj2nm0v`, `qp815fhz`) waits:pse2edt7 ^psgd2cv7
  - [x] A test for change `uxzxysln`: `plugins.edit.apply` refuses a draft whose own `test/` folder is red and leaves
        the running version (landed as 37c87f8ae683 in main e5b04e766ecd; red `cfc3d32038d5c138`, handover
        `96ea4339b13a6285`) ^psgd3tf8
  - [x] The refusal of a draft whose tests fail names the failing tests, whatever the test's shape: `plugins.edit.apply`
        quotes only the last 1200 characters of the run, so a failure inside `it.effect` shows stack frames instead of
        the test's name; read the failing names from the runner's summary (found while writing `psgd3tf8`) ^psgd4nm7

## Still open

- How well an agent keeps a change through a real update is not measured. Step 4 measures it before update preparation can be turned on by itself.
- The recorded check of a purely visual request is a picture and a sentence. Whether an agent judges it reliably is unknown.
- `buildIslands` cannot build the larger views yet, so step 3 may first need its module list extended.
- Limiting the reading agent's tools as described is not checked against each agent CLI. A CLI that cannot be limited must not do this work.

## Review record for the original candidate

Megacook evidence in `.tmp/megacook/2026-12-27/`, including research.md, neutral answers, prompts and
verbatim reviews. Both outside seats named VS Code and Obsidian. Codex proposed Git and temporary preview,
then required approval before preview. DeepSeek preferred patch replay and fewer prompts. Keep patches for
review given the replay results. The follow-up limits exact approval to outside code and outgoing material.

The blind council reviewed selected main source extracts and design briefs. Codex and DeepSeek scored 6 and
4, then 8 and 8 (the checker counted DeepSeek's confidence of 7 as its score), then 9 and 8. Final checked
median 8.5. Both flagged destructive sync and trust carryover. Added quarantine, writer fencing, crash proof,
exact object review and semantic tests. Kept both manifest locations since the same validation can cover both.
DeepSeek's first-round arithmetic was wrong, the replay gain is 18. To do: audit the loaders before implementation.

An Opus reader reviewed 9526fe746de5 on 27 December after the owner's words of 14:44. That reading replaced the evening council seat. It moved the agent
to the centre, removed every choice between code lines, reduced the separate approvals for outside code to one informed yes, and added Undo for one
plugin, the limits on an agent that reads a stranger's code, edits missing from exports, and built-in edits across a release.
