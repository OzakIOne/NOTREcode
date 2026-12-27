# @notrecode/terminal

A terminal panel: a login shell (`$SHELL -l`) in the thread's workspace, drawn with xterm.js, that survives page
reloads, kernel restarts and server restarts because the processes supervisor owns it. Owner only.

References: DSH's terminal drawer and dshfiles' `sidebar-terminal` (selection → composer excerpt, MIT, excerpt rules
ported in `src/ui/excerpt.ts`), VS Code's integrated terminal in its Panel (bottom area, ⌘J), Linear/Raycast for the
quiet single-action overlay.

## Operations (`@notrecode/terminal/contracts`)

| Operation         | Kind         | What it does                                                                                                                                                                                                                                               |
| ----------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `terminal.open`   | mutation     | Opens (or finds again, by `key`) `terminal:<thread or here>:<key>`: `processes.start` with `terminal: { cols, rows }`.                                                                                                                                     |
| `terminal.list`   | query        | The terminal processes, newest first; `thread` keeps one thread's.                                                                                                                                                                                         |
| `terminal.input`  | mutation     | Types into it (`processes.input`).                                                                                                                                                                                                                         |
| `terminal.run`    | mutation     | Runs code in the first of `open` (keys), then a terminal it opened moments ago, whose shell is at its prompt, else in a new terminal, and answers which; `folder` runs it in that folder of the workspace.                                                 |
| `terminal.resize` | mutation     | Sizes it (`processes.resize`).                                                                                                                                                                                                                             |
| `terminal.follow` | subscription | Its output byte for byte: the recent screen (2 000 lines), then each chunk (16 ms reads of the log, 250 ms once it is quiet), `Running` when what the shell runs in the foreground changes (read about once a second, every 5 s once quiet), then `Ended`. |
| `terminal.close`  | mutation     | Hangs it up and ends its group (`processes.stop`); its log stays readable.                                                                                                                                                                                 |

Every call first checks the caller is the installation owner (its session says so, or an in-process caller rooted at
the owner, as `webmcp` checks) and otherwise fails `TerminalRefused` before anything starts. A non-loopback bind always
has sessions: without `web-auth`, `notre serve` binds loopback only. The terminal ops are in the `@admin` exposure group.

## Panel

`terminal` panel kind, `opensIn: 'bottom'` (the layout's bottom dock, `Ctrl+Alt+J` toggles it), several instances
allowed. A panel names its shell by its own panel id, so a reload opens the same key and replays the screen. xterm.js
and its stylesheet load in their own chunk only when a terminal panel mounts (`src/ui/xterm-view.ts`). Selecting output
shows **Add Terminal 3-4 to chat** (also ⌘⇧E / Ctrl+Shift+E): the selection (4 000 characters at most) becomes an
annotation draft of the thread (`annotations.add`), the chip the composer sends as a quote.

Closing a terminal panel whose shell runs something asks first, as VS Code's and iTerm's terminals do; a shell at its
prompt closes silently. "Runs something" is the terminal's foreground process group when it is not the shell's own
(`src/foreground.ts`, one `ps -A -o pid=,pgid=,tpgid=,comm=` read per second while the panel follows,
one every 5 s once the terminal has been quiet for 3 s): background jobs
and prompt helpers (a git-status daemon) never count. The panel sends the question as `IslandEvents.ClosePrompt`; the
layout asks it on every close of that panel. A shell exiting non-zero sends `IslandEvents.Alerted`: in the hidden bottom
panel, its status item flashes a dot. The per-second read leaves no span (one a second per terminal would flood the
trace store); a failed read counts as nothing running.

A follow slows down once nothing was printed or typed for 3 s (`src/follow-pace.ts`): 4 log reads a second instead of 62,
and a `ps` and a record read every 5 s instead of every second. `terminal.input` and `terminal.close` wake it at once, so
an echo is as fast as before; output nobody typed for can show up to 250 ms late (`followIdlePollMs`).

**Run in terminal** (a shell block of an answer, a package.json script) runs the code in the first of the open terminals
it may go to, then a terminal it opened moments ago (when `open` is given), that is at its prompt and not taken, else in a
new one; a terminal that runs something (`npm start`) is passed over. The page sends `open` keys and shows the terminal
the answer names (`from` in `runInTerminalCommand`); code stays out of panel params, so a reload runs nothing. The server
decides, one press at a time: a taken terminal is waited for before the ones after it, at most two open ones are tried,
and when none is free it waits briefly only for one starting or still settling; busy and not starting is not asked
again. A shell is free when it holds its terminal's foreground, its own pid is a known shell with a line editor (`sh`,
`bash`, `ash`, `rbash`, `zsh`, `fish`, `ksh`, `mksh`, `tcsh`, `csh`, `yash`, `pwsh`; `nu` and `elvish` lack `&&` and get a new
terminal; after `exec tmux` it is not), and `stty` says `-icanon`, `-echo`, and either `-iexten` or `lnext` other than `^V`
(a one-key or silent question sets `lnext` to `^V`; zsh `vared` and bash `read -e` run the line editor itself and cannot
be told apart). Unreadable state is not free; dash never is; others get a new terminal. Ctrl+C goes first, so a half-typed
line or open quote never joins the code; after the keys are typed the terminal stays taken until its echo is quiet, or
after 1 s until the shell no longer reads a line or its output is quiet, at most `startupMs` longer, so a long block
survives the next press and a printing job cannot hold it for ever. A reused terminal that does not come back is left
alone and the next idle open one takes the code (a new one only when none is), while a fish that prints nothing for Ctrl+C
counts as back after 300 ms at its prompt. A script runs in its own folder by full path, wherever the terminal is: `folder`
resolves against the workspace (absolute stays), and a missing or non-directory folder is refused before a pick. A code
block's button sends `folder: ''`, so the block runs at the thread's workspace root wherever its shell moved to: the `cd`
stands on its own line before the code, never joined to its first line with `&&`, which a background job would take into
the background whole (`cd '<w>' && pnpm dev &` leaves bash where it was) and `||` would read as its own. Code over one
`terminal.input` is sent in pieces of at most 65,536 characters, never split inside a surrogate pair. A new terminal gets
the code only at a prompt too (`nu` and `elvish` count here): when none shows within `startupMs` (a slow or asking rc
file, or `dash`, whose prompt cannot be read), nothing is typed, and the terminal says so and what to do next.

## Tests

- `test/follow-pace.test.ts`: how often a terminal in use and a quiet one are read, and that a key ends a quiet one's wait.
- `test/terminal.test.ts`: a caller from another installation is refused on every call before a supervisor starts;
  the excerpt's line labels, last-row rule and bound.
- `test/foreground.test.ts`: the foreground commands from macOS and Linux `ps` rows (prompt, running, helpers ignored).
- `test/terminal-ui.effect.test.ts`: the panel's close question while its shell runs something, its alert on a failing exit.
- `test/terminal.system.test.ts` (real supervisor): open by key, type, follow the echo, reopen the same key returns the
  same pid, it lists as a terminal process, close ends the follow with `Ended`; `terminal.run` takes a free
  terminal, drops a half-typed line, and opens a new one while `cat` or `read` runs.
