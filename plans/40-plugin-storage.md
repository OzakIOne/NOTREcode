# 40 — Simple storage for small plugins

Status: building (owner, 2026-12-30: "Yes, in that order"; orchestrator, 2026-12-31: first slices in parallel). Building block 5 of 5. Audit row D17 in
[plan 34](34-duplicate-systems.md).

K2 implementation (PS3 remains a candidate) uses 5,000,000 bytes for small preferences and snippets, shared across owners of one plugin. Raise `storage.pluginKvQuotaBytes` to allow more. Keys and serialized JSON count at their stored byte lengths.

Resume here: K1–K4 written. K4 is the last slice. K2–K4 tests unrun by owner order 416mw5f0. The installed plugin reads PluginStorage during setup. plugins.storage scans a prefix for any named plugin within the caller’s accessible owners. Installation data requires the installation owner. Handles stay bound to the plugin id and check owner access on reads and writes. Operations guard user-requested changes.

## 1. The question

Where does a small plugin keep a few values (a last choice, a cache of names, a list of snippets) without writing SQL,
tables and numbered migrations, on every runtime NOTREcode runs on?

## 2. What exists

Every plugin writes its own SQLite tables and migrations through `@notrecode/storage`, even for a handful of keys.
Settings go through `config` (Schema, defaults, export), which is for options, not data. In the browser,
`deviceStore` keeps a value in `localStorage` (`packages/web-plugin/src/device-store.ts`).

## 3. The design

1. One service and its operations: `get`, `set`, `delete`, `scan { prefix, after?, limit? }` (opencode's storage
   shape), values are JSON checked by a Schema the plugin passes.
2. Scoped per plugin id (no plugin reads another's), and per owner: installation (default), project, thread or person.
3. One table in `@notrecode/storage` (`plugin_kv`: plugin, scope, owner, key, value, updated_at), no live fan-out. A
   plugin that needs live sharing uses the sync engine (plan 35) instead.
4. A quota per plugin (setting, default 5 MB as Figma's `clientStorage`), with an error that names the setting.
5. Portable (golden rule 5): a plugin's data is part of its export and import; removing a plugin keeps its data unless
   the removal is called with the opt-in, which previews first (rule 17).
6. Reachable by installed plugins' server code through the plugin API, and by agents as a read-only query for
   inspection; writes run only when the user asked.
7. `deviceStore` stays for values that belong to one browser.

## 4. Decisions

| Id  | Decision                                                                                                                                                                                                                                       | Status                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| PS1 | A separate key-value table, not a non-shared kind of the sync engine: no change log, no fan-out, cheaper                                                                                                                                       | `CANDIDATE`                     |
| PS2 | Plugin-scoped, owner-scoped; another plugin cannot read it                                                                                                                                                                                     | `CANDIDATE`                     |
| PS3 | 5 MB per plugin by default, configurable                                                                                                                                                                                                       | `CANDIDATE`                     |
| PS4 | Part of plugin export/import; deleted only with an explicit opt-in on removal                                                                                                                                                                  | `CANDIDATE`                     |
| PS5 | K1 binds the handle to the plugin id in the plugin's own setup, since a call carries no plugin identity today (`packages/kernel/src/invocation.ts`); the refusal of a call naming another plugin moves to K4, where operations reach the store | `DECIDED` (planner, 2026-12-31) |

## 5. Slices

| Slice | What                                                                                                                          | Proof                                                                                                                                                                                                     |
| ----- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1    | Table and a handle bound to one plugin id (`makePluginKv(plugin)` in `@notrecode/storage`): get/set/delete/scan, owner scopes | unit: scan by prefix pages with `after`; plugin B's handle cannot read plugin A's key; one key under two owners is two values                                                                             |
| K2    | Quota and the recovery message                                                                                                | unit: a write past the quota is refused with the setting's name; nothing partial is kept                                                                                                                  |
| K3    | Export, import, removal preview                                                                                               | unit: export then import into a scratch home gives the same keys; removal without the opt-in returns a preview only                                                                                       |
| K4    | Installed plugins' server code and the read-only agent query                                                                  | unit with a test plugin loaded from a folder: it stores and reads back; an agent's write without the user's ask is refused by its guard; a call naming another plugin or owner than its caller is refused |

Moving small existing stores onto it is plan 41 R12.

## 6. Out of scope

Large blobs (artifacts own them); queries beyond prefix scans; sync between devices (plan 35).

## 7. References studied

| Reference                             | What we take                                                                                      | Source                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Figma `clientStorage` (leader)        | get/set/delete/keys, plugin-scoped, 5 MB, not shared; `setPluginData` travels with the document   | read: developers.figma.com/docs/plugins/api/figma-clientStorage (2026-12-30) |
| VS Code `Memento` (leader)            | globalState and workspaceState per extension                                                      | _(recall)_                                                                   |
| Raycast `LocalStorage` (leader)       | Per-extension async key-value                                                                     | _(recall)_                                                                   |
| opencode plugin storage (open source) | `StorageEntry { key, value: Schema.Json }`, `scan { prefix, after, limit }` → `{ entries, next }` | read: `~/.references/opencode/packages/plugin/src/storage.ts`                |

## Council

Seats Claude Opus 5.6 and GPT 6.3 Astra, read-only, invented data only; rounds kept in `.tmp/council/2026-12-30/r1` and
`r2` of the planning workspace (`council:check` passed both). Two seats: the DeepSeek Flash seat was skipped by the
orchestrator's decision (2026-12-30), and the owner read the plans on these two.

| Round                 | Opus | Astra | Median |
| --------------------- | ---- | ----- | ------ |
| 1 (first draft)       | 8    | 8     | 8      |
| 2 (round 1 folded in) | 8    | 9     | 8.5    |

Every round-2 finding was checked against the code and folded in this revision. Open: none raised in round 2.
