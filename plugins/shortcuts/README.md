# @notrecode/shortcuts

Keyboard shortcuts as data: one list, kept in the installation or its active profile and the same for everyone who uses
it, of one recorded key stroke that runs one page command. Off by default until S1b lets the page read the list; nothing
dispatches a stored key yet.

## A binding

A binding is `{ id, keys, steps, scope }`: a stable `id`, exactly one recorded stroke (`Mod+J`, `Mod+Shift+K`; Mod and/or
Alt are required), exactly one `Command` step naming a page command with no input field, and the `Anywhere` scope. A
list holds at most 200 bindings. Later slices add inputs, kinds of step and scopes; S1a stores none of them.

## Where the list lives

One list of shortcuts is kept in the installation or in its active profile, the same for everyone who uses it, never in
a project document, a committed profile or a thread (`homeSettings: ['bindings']`). A trusted project that ships a
`shortcuts.bindings` value changes nothing. A person with no profile of their own is not refused: an unscoped save
lands in the installation, and `shortcuts.list` says so through `hasProfile`, which is whether the profile in use
(`profiles.list` → `active.source`) is a home one. `profiles.export` and `profiles.import` carry the setting with the
person.

## Only a person writes them

`shortcuts.bindings` is marked in `personSettings` (with `personAsks`), so every path that writes a configuration
document refuses an agent acting for the owner: `config.set`, `config.unset`, `config.write`, `config.import`,
`config.revert`, `config.undo`, `profiles.import` and `plugins.configure`. `shortcuts.set` and `shortcuts.remove` are
also `personOnly`. The value's own rules live in `writeProblems`, so `config.set` refuses a duplicate id, a duplicate
stroke and a stroke the page keeps exactly as `shortcuts.set` does.

## In an installation with an organization, an owner or admin sets them

The list holds for the installation, so `members` counts `shortcuts` among the settings that reach beyond one thread:
`shortcuts.set`, `shortcuts.remove`, `config.set`, `config.unset`, `config.write`, `config.import`, `config.revert`,
`config.undo`, `profiles.import` and `plugins.configure` are refused to a member, a viewer and a guest, and the stored
list is untouched afterwards. `shortcuts.set` and `shortcuts.remove` answer `ShortcutRefused` with the guard's reason
and a hint naming who sets them. An owner or an admin passes on every one of those paths. An installation with no
organization is unchanged: the person writes their own list.

## Operations (every channel)

| Id                 | Kind                  | CLI                      | What                                                                                                                                                                                                                           |
| ------------------ | --------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shortcuts.list`   | query                 | `notre shortcuts list`   | The list, each binding with the layer it came from (`installation` or `profile`), and whether the caller keeps one in a profile of their own. The list answers the person's bindings only; the page's defaults join it in S1b. |
| `shortcuts.check`  | query                 | `notre shortcuts check`  | Who already holds these strokes (ignoring one binding id), and whether the page refuses the stroke to a person.                                                                                                                |
| `shortcuts.set`    | mutation, person only | `notre shortcuts set`    | Save one binding; the same id replaces it. Writes through `config.set` by `Kernel.invoke` as the caller, so the guarded store, history and undo apply. Answers `generation: null` because the field is in `liveSettings`.      |
| `shortcuts.remove` | mutation, person only | `notre shortcuts remove` | Remove one binding by id through `config.set`, as the caller; removing the last one saves an empty list.                                                                                                                       |

The same declaration in `src/exposures.ts` makes them agent tools, MCP tools, the `notre shortcuts …` commands and web
palette actions. No second store and no file write: the config plugin's guarded store is the one writer.

## A concurrent change is not lost

`shortcuts.set` and `shortcuts.remove` read the list, then call `config.set` with `expected`: the value they read, or
`null` when no layer set it. `config.set` compares `expected` with what the layer holds inside its own lock and refuses
with `ConfigChanged` before writing anything; the shortcut then reads the fresh list and re-applies its change, up to
eight times. A binding another writer added in between stays.

## Tests

- `plugins/shortcuts/test/shortcuts.test.ts`: the binding contract, the 200-binding ceiling, and every `writeProblems`
  rule (duplicate id, duplicate stroke, a page default and a browser key).
- `plugins/config/test/person-settings.test.ts` (`a person’s shortcuts`): every write path refused to an agent, the
  owner's save and remove answering `generation: null`, a trusted project changing nothing, the installation fallback
  and `hasProfile`, `profiles.export`/`import`, the writeProblems rules through `config.set` and `shortcuts.set`,
  `shortcuts.set` refusing a duplicate id already on disk, `shortcuts.check` (holders, `exceptId`, refused stroke),
  every operation exposed as a tool, a stale `expected` refused byte for byte, a concurrent writer on `set` and on
  `remove`, removing the profile's last binding over an installation list, and a stored list that cannot decode.
- `plugins/members/test/installation-shortcuts.test.ts`: a member, a viewer and a guest are refused on every way into the
  list and the stored list is the same afterwards, an admin and the owner set it through each one, and with no
  organization the person's own save is unchanged.
- `apps/cli/test/thin-import-graph.test.ts` (`diskConfig applies the home-settings rule from the generated
  placements`): a trusted project's shortcuts are ignored through `diskConfig` itself, and the generated placements
  match the real built-in list.
- `packages/runtime/test/live-settings.test.ts`: `shortcuts.bindings` counts at the next call and builds no
  generation.

A recorded CLI session is not committed yet: the recording tool boots a web instance, so `features.json` declares no CLI
recording for now (`Unverified` in the change report).
