# Open any file on the machine: VS Code, Zed, DSH, Finder (2026-12-11)

Owner: "should have a way to open any file (even those not inside a project; from an absolute path or just by exploring a
drive → use case: opening lead-tools/daily-driver-checklist-2026-12-11.md at any time); maybe reuse the files plugin".

The need, stated neutrally and sent to two DeepSeek Flash seats before any code (answers verbatim in §3): a person runs
coding agents on a machine they reach through a web app, and next to a thread they read code in that thread's checkout.
They also keep notes, checklists and specs outside any project and want to open any file on that machine, by typing an
absolute or `~` path or by browsing home, a mounted volume or a recent folder; Markdown renders; the project tree, quick
open by name and jump to line keep working. Constraints: the machine's owner only (never a guest, viewer, public link or
anonymous share), read-only outside the project, the server's existing secret-file guard still applies, phone 390 px and
desktop, keyboard-only.

## 1. References

| Product                                                | Why it is a reference                                                                                                                     | Source                                                                                                                                                                        |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VS Code / Cursor (desktop)                             | The editor most people already know: Open File, Open Recent, Quick Open, Explorer, breadcrumbs                                            | [Code navigation (Quick Open)](https://code.visualstudio.com/docs/editing/editingevolved), [User interface](https://code.visualstudio.com/docs/getting-started/userinterface) |
| VS Code for the Web (vscode.dev) / code-server         | The same editor as a page, with a browser file system instead of the host's                                                               | [VS Code for the Web](https://code.visualstudio.com/docs/remote/vscode-web)                                                                                                   |
| Zed                                                    | A fast local editor: Command Palette, File Finder, Project Panel, Open Recent                                                             | [Finding & navigating](https://zed.dev/docs/finding-navigating), [Getting started](https://zed.dev/docs/getting-started)                                                      |
| DSH editor (`~/dev/dshfiles/plugins/@dshfiles/editor`) | The origin of our Files panel, and the closest thing to our own harness: an absolute path opens as a tab, read-only outside the workspace | plugin source `src/open-file.ts`, `src/editor-document-machine.ts` (read this machine, 2026-12-11)                                                                            |
| Finder (macOS)                                         | The "explore a drive" baseline every person knows: Go to Folder, sidebar roots, Recent                                                    | [Go to Folder](https://support.apple.com/guide/mac-help/mchlp1236/mac) _(recall: the page refused a text fetch)_                                                              |
| File Browser (`filebrowser`)                           | A web file manager for a whole server: path bar, root/home switch, read-only mode, error states                                           | [filebrowser docs](https://filebrowser.org/) _(recall)_                                                                                                                       |

### Anatomy, measurements, interactions

1. **VS Code desktop.** `⌘O` (File > Open File…) opens the OS dialog for one file; the file opens in a tab that is not part
   of the workspace's folder. `⌘P` Quick Open searches the workspace by name, and typing a path with a `/` searches that
   folder; a full absolute path opens the file (the list falls back to "Open <path>"). `Ctrl+R` / File > Open Recent lists
   recent workspaces and files. The Explorer tree is workspace-only; an absolute-path file shows in a tab with no tree
   row. Markdown: the built-in preview is a second tab/toggle (`⌘⇧V`), source stays the default. Tree rows ~22 px, 8 px
   indent per level; the header has one path breadcrumb.
2. **VS Code for the Web / code-server.** The same commands, but the file system is the browser's picked folder (File
   System Access) or the server's workspace; "Open File" picks a folder once and everything stays under it. It proves the
   browser-first anatomy: one tree column, one editor, a command palette that names every action, and a clear empty state
   when no root is granted.
3. **Zed.** `⌘P` is "open any file in your project" (file finder, fuzzy, path narrowed); `⌘O` opens a folder, not an
   arbitrary file; File > Open Recent lists projects. Command palette `⌘⇧P` executes actions. So Zed treats "a file outside
   the project" as outside the model entirely: a project is a folder, and one opens another window for another folder.
4. **DSH editor.** `dshfiles:open-file` carries `{ path, line, cwd }`; a path that is absolute or outside the session's
   roots stays absolute, and the editor opens it as a tab (the comment in `editor-document-machine.ts` says a file
   outside the workspace simply "has no change feed"). Saving goes through the workspace write API. So DSH already
   supports "open any file by path", read-only outside the workspace, without a browse UI.
5. **Finder.** `⌘⇧G` Go to Folder takes a typed absolute or `~` path and selects it where it lives; the sidebar has
   Home, Recents, Applications, Desktop, Documents, Downloads and every mounted volume; `⌘⇧C` opens the computer (all
   volumes); column view drills down a folder per column and Back returns. The path is the address; browsing and typing
   are two routes to the same place.
6. **File Browser.** One path bar with an editable absolute path, a root switcher, folder rows, per-type previews,
   explicit Permission denied / not found states, and a read-only mode; no client-side tree cache — each folder is one
   request, so a huge folder or an unreadable mount fails locally.

## 2. Element → best → today → verdict

| Element                       | Best at it                               | Today (Files panel, tools-core)                                                                 | Verdict                                                                                                                     |
| ----------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Open by typed path            | Finder `⌘⇧G`, VS Code Quick Open         | Go to file only searches the workspace; a foreign path is refused by the resolver (with a hint) | **Copy**: the same box accepts `/…` and `~/…`; Enter opens it, a folder lists there. `⌘P` from the page already focuses it. |
| Browse roots                  | Finder sidebar, File Browser             | none                                                                                            | **Copy**: one "Browse…" row in the tree bar: Home, each mounted volume, recent folders, and the typed-path hint.            |
| Folders and files one level   | Finder, File Browser                     | workspace tree only, `fs.list` on thread-relative paths                                         | **Copy**: the same rows, keyed by absolute path, the parent one click away; a folder is a row that drills down.             |
| Read-only outside the project | VS Code (tab outside the folder), DSH    | every open file is editable                                                                     | **Adapt**: no Edit/Save for a file outside the workspace; the status line says read-only. Inside it keeps Edit.             |
| Markdown                      | GitHub / VS Code preview                 | Markdown preview toggle exists for workspace files                                              | **Reuse** it unchanged for any file: it already renders through `markdownNodes`.                                            |
| Path display                  | Finder column title, VS Code breadcrumbs | workspace crumbs, relative only                                                                 | **Adapt**: absolute crumbs (`/` / `Volumes` / `Work` / …) with the file name last; each crumb navigates there.              |
| Errors                        | File Browser                             | workspace errors typed and hinted                                                               | **Copy**: not found, not a folder, permission denied, secret path, too large — each with the next step.                     |
| Security                      | —                                        | owner-only flags on secrets/admin operations; guest exposure is a ceiling                       | **Copy** the existing mechanism: `ownerOnly: true` on the operations + not in `@guest`, plus the tools' `closed()` guard.   |

What none of them do that we need: the same panel keeps a thread's workspace tree and an arbitrary machine file side by
side (VS Code phones this in through tabs; DSH has no browse UI), and the arbitrary open has to be refused to a guest of
the thread even though the thread is theirs. Both follow from being one page per thread rather than one window per
folder.

## 3. Asked first (ask-rephrased), two Flash seats, round 1

Prompt: `.tmp/ask-neutral.md` (the neutral need, no maocode names, paths or screenshots). Seats:
`opencode-go-mathias` and `opencode-go-alex` through `lead-tools/briefs/flash-seat.sh`. The first answers were cut by the
seat's 8 000-token ceiling (the model spends most of it reasoning); both were asked again for ≤450 words. Verbatim:

- `ask-r1-mathias.truncated.md` / `ask-r1-alex.truncated.md` (cut answers, kept as they came)
- `ask-r1b-mathias.md` (complete)
- `ask-r1b-alex.md` (complete)

Both named the same three products, independently: **code-server / VS Code (Web)** for the editor surface (tree, quick
open with absolute/`~` paths, markdown preview/raw toggle, image viewer, keyboard), **File Browser** for arbitrary-server
browsing (path bar, home/mounts/recent roots, lazy/paginated listings, permission and not-found states, read-only as a
first-class state), and **JupyterLab** for the contents/file API shape and command-palette "Open from path" (Theia
optional for a file-system provider abstraction). Both also converged on the order of work: one server-side resolver
(expand `~`, normalize, resolve symlinks, owner-only, the same dotenv/credential denylist, outside-project read-only),
then one read API with typed errors and lazy listings, then two scopes in the existing view (project / machine), then the
viewers, then tests. Copy/skip: copy the browsing and viewer patterns, skip anything writable outside the project, share
links, uploads, terminals, extensions, kernels, and multi-root tabs.

Two ideas we would not have thought of, both adopted in spirit:

1. Mathias: a read-only "peek" state that is visibly tied to the conversation, with a lock/"outside project" banner and
   "open containing folder" / "send path to agent" without ever exposing write or terminal access. → taken: the read-only
   state is explicit in the status line, and the browse rows stay one file view, no second editor.
2. Alex: detect absolute/`~` paths and `file:line` refs in agent messages, logs and terminal output and make them
   clickable read-only previews, adding their folder to Recent. → partly taken: the page's existing path opener already
   links every `[path](src/a.ts:42)`; an absolute path in an answer now opens in the same panel through the typed-path
   route, and its folder joins Recent.

Conflict to note: both seats wanted "recent folders" as a root, from the server; we keep recents in the panel's browser
storage (like VS Code's Open Recent, which is per profile) because the server side would have to write on read, and this
feature must be read-only by default.

## 4. Decision

Build on the existing Files panel (golden rule 15), not a second file view:

1. Two owner-only read operations in `tools-core`: `fs.open` (any path on the machine: a folder as its one-level entries,
   a text file as its text, an image to draw; `~` expanded server-side) and `fs.browseRoots` (home and the mounted
   volumes). Neither is in `@guest` and neither becomes an agent tool; both carry `ownerOnly: true`, and their
   implementation re-checks the owner with `callerRootedAtOwner`. One span per read (`file open`, `file browse roots`).
2. The resolver's guard is reused verbatim: a hidden folder at the top of home or of a volume, and any `.env*` file, stay
   closed even to the owner's session; a closed path is refused with the reason and a next step.
3. The Files panel's Go to file box (⌘P from the page) takes `/…` or `~/…`: Enter opens the file, or browses the folder.
   A "Browse…" button in the tree bar opens a root list (Home, volumes, recent folders, "type a path"), and the tree
   column shows the browsed folder with absolute breadcrumbs. Files outside the workspace are read-only (no Edit), inside
   it they keep Edit; Markdown renders through the existing preview.
4. Failing-first tests: the owner-only refusal (a non-owner credential), the secret guard (`.env`, `~/.ssh/id_rsa`), the
   absolute and `~` open, a folder listing, and the panel scene that types an absolute path, presses Enter, and asks for
   the open.

Left out, with reasons: an OS picker (a page cannot open one for the server's machine), recursive indexing of the whole
machine (a walk that can read every file is a different security question, and quick open by name stays workspace-only),
write or rename outside the workspace, and the recents store on the server (read-only by default).

## 5. Built (2026-12-11)

1. `plugins/tools-core/src/contracts.ts`: `fs.open` and `fs.browseRoots`, both `ownerOnly: true`, in `anyPathOperations`
   (registered by `toolsCorePlugin` and `capability-builtins`, listed by `node tooling/plugin-contracts` for `mao ops`),
   added to `uiOperations` in `packages/runtime/src/exposure.ts` and to no guest list; not in `toolOperations`, so no agent
   (a guest's included) gets them as tools.
2. `plugins/tools-core/src/fs-tools.ts`: the implementation, one span per read (`file open`, `file browse roots`), the
   owner re-check (`callerRootedAtOwner`), `~` expanded against the server's `HOME`, home + `/Volumes`, `/media`, `/mnt`,
   `/run/media` for the roots, and the tools' own guard reused through `workspace.ts`'s exported `isClosedRelative`.
3. Security: a symbolic link is judged by its real path (`fs.realPath`) before it is read or listed, so a link cannot
   become a way around the guard, and the guard also judges against the real path of home and of each volume, so a home
   that is itself a link (`/home` → `/var/home`) keeps its hidden folders closed (tests: a link to a hidden home folder is
   refused, with a plain and with a linked home; each fails without its check). `insideWorkspace` is judged on the real
   path too, so a link out of the workspace never offers Edit.
4. `plugins/tools-core/src/ui/files.ts`: Go to file takes `/…` and `~/…` (one row, Enter opens or browses), a Browse…
   button opens the root list (Home, volumes, this device's recent folders), the browsed folder draws its entries with
   breadcrumbs that read from `~` under the server's home (else `/`, last two folders kept) and an up row, a file outside the workspace is read-only (no Edit, the status line says so), and
   Markdown renders through the renderer the panel already had.
5. Proof: `plugins/tools-core/test/fs-any.test.ts` (9 tests: absolute read, folder listing, `~`, the secret guard, the
   two symlink cases, the owner refusal on both operations, the roots), `plugins/tools-core/test/files-panel.effect.test.ts`
   (typed absolute and `~` paths, browse from a volume, Edit kept inside the workspace; 32 tests),
   `packages/runtime/test/guest-exposure.test.ts` (a guest or a share link never reaches `fs.open`).
6. Captures on the scratch app (`verification/src/scratch up --project <fixture>`, scripted model, `NOTRECODE_WEB_OWNER=1`
   so the dev page is the owner, a made-up `~/notes` in the scratch home so no real file is shown), in
   `apps/web/artifacts/open-any-file/`: `desktop-01-path.png` (a typed `~/notes/release-checklist.md`, one row),
   `desktop-02-browse-roots.png` (Home `~`), `desktop-03-browse-tree.png` (`~ / notes`, `.env` listed but closed),
   `desktop-04-markdown.png` (the checklist rendered, `522 B · read-only`, Preview/Source), `phone-01-markdown.png` (the
   typed `~` path opened with Enter) and `phone-02-browse-roots.png` (390 px). Taken by one Playwright script over the
   palette and the panel's keys, since `shot` only clicks.

Visual council (2026-12-11, the six captures above next to VS Code's explorer and breadcrumbs as real pictures): round 1
Flash mathias 6, Flash alex 6, Opus 8. Fixed from it: the root list replaces the project tree, Read-only stays on a phone
header, secret rows carry a key icon and a short tooltip without the path, `..` has an up arrow, Browse is an icon, the
placeholder fits, one group drops its heading. Round 2: Flash 8, Flash 8 (Opus 8 from round 1): median 8. Left from
round 2 (not blocking): the phone header truncates a long name beside Preview/Source, the tooltip can cover the row
above, and the typed path scrolls to its tail.

Not done, named: Browse mode is not in the panel's shareable URL state (a host path in a link is a leak
we chose to avoid), and `~` means the server process's home, which on a remote install is that machine's user.
