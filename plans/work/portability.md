---
work: plan
id: smxzc8at
workstream: rcjhw814
short: Portability
audience: internal
---

# Portability: the whole setup in one export, round-tripped and diffable

Owner, 2026-12-06: "easy export of the current config/profile". Golden rule 5: the whole configuration, one plugin's or
one feature's can be exported, shared and imported, and the user always sees what differs from the defaults. The blind
three-seat review scored portability 4 / 5 / 6 and found one real bug. Theme export itself is
[themes-v2](themes-v2.md) T3; this plan puts themes, layouts and the rest into the configuration and profile exports.
Never touches
[config-operations-plan](config-operations-plan.md) or [config-islands-plan](config-islands-plan.md).

## 1. Review claims, verified (main `vsqqklou`, 2026-12-06)

| # | Claim (seat) | Verdict | Evidence |
| - | ------------ | ------- | -------- |
| 1 | `config.export` / `config.import` are versioned, per plugin or key, redact secrets, preview before apply, `notre1.` share string (all) | ✓ | `plugins/config/src/contracts.ts:291,338`; `plugins/config/src/service.ts:426-500` |
| 2 | **Installed-plugin config is exported but import never applies it** (Sol) | ✓ bug | export writes `plugins.installed.<id>.config` into each row (`service.ts:459-470`); import reads `document.plugins.installed` only for ids and install hints (`service.ts:535-539`) and applies registered settings only; the row's `config` and `grant` are dropped |
| 3 | Layouts and presets are not exported (Opus, Flash) | ✓ | `plugins/config/src/portable.ts` has no layout, preset or theme; docklayout stores layouts per device and presets per user (`packages/docklayout/src/contracts.ts:12`, `docklayout.presets.*` :66-101) |
| 4 | Themes, packs, skills, compositions not in the export (Flash) | ✓ | no such section in `service.ts` export or `portable.ts` |
| 5 | Profiles carry `layout` and `theme` names and have export/import/share (Flash) | ✓ | `plugins/config/src/profile-contracts.ts:167-168,258,268` |
| 6 | `profiles.diff` emits setting rows only; theme, layout and plugin-set differences are invisible (Flash) | ✓ | `plugins/config/src/profile-diff.ts:10-22` (`ProfileDiffRow`: key, plugin, value, default, base) |
| 7 | Profile appearance carries names the web parser maps to built-ins only (Sol) | ✓ | `apps/web/src/web/theme.ts:114-125`; fixed by themes-v2 T7 |
| 8 | Settings registry indexes runtime and built-in schemas only (Sol) | ✓ | `plugins/config/src/registry.ts:406-412` (`makeRegistry` over `coreSettings` and `builtins`) |

VISION 2.3 reads ✓ "Export, share and import the whole configuration…": claims 2–4 make it ◐ (edited by this
review's VISION change).

## 2. Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| R1  | **Installed plugins round-trip.** The registry indexes an installed plugin's settings Schema from its manifest (the plugin-host already reads it); `config.import` previews and applies `plugins.installed.<id>.config` through that Schema, and `grant` as a pending grant a person approves (never auto-granted). A plugin not installed keeps today's hint. | `PREFERRED` |
| R2  | **Sections beyond settings.** The export document grows optional sections, each opt-in by name (`include: ["settings", "plugins", "layouts", "themes", "packs", "skills", "compositions"]`, default `settings` + `plugins` as today): `layouts` (docklayout presets, and the current device's layout as a named preset, never another device's), `themes` (user themes as data, from themes-v2 T3), `packs` (user-defined packs and looks), `skills` (user and project skills' files, by content hash), `compositions` (operation compositions). Each section imports through its owner's operation (docklayout, themes, plugin-manager…), with the same preview-then-apply contract. | `PREFERRED` |
| R3  | **The owner decodes its section.** `config.export` asks each section's owning plugin for its part through one operation contract (`portable.section.export` / `.import`) instead of reading their stores; a plugin that is off contributes nothing and the preview says which section was skipped and why. | `PREFERRED` |
| R4  | **Profile diff shows everything a profile changes.** `profiles.diff` rows gain a `kind`: `setting` (today), `plugin` (on/off, installed source), `theme` (name and, with themes-v2, the resolved token diff), `layout` (preset name and panel set). The web profile page and `notre profiles diff` group by kind. | `PREFERRED` |
| R5  | **One "export my setup" action.** Settings › Profiles › Export, `notre config export --all` and the palette produce one document with every section the user picked, a byte size, the secret aliases it names (never values) and a share string when it fits. | `PREFERRED` |
| R6  | Memory and thread history are not configuration: they stay with `threads.export` and backup. | `DECIDED` (VISION 5.2 covers threads) |
| R7  | Exporting another device's layout | `REJECTED`: layouts are per device by design; presets travel |

## 3. Performance gates

Export and import run on demand, never at boot; the floor in [tooling/composition](../../tooling/composition/README.md#the-floor-a-change-is-held-to)
must not move. R3's section contract is resolved lazily (no section owner module loads until an export asks), checked by
`packages/runtime/test/minimal-boot-closure.test.ts`.

## 4. Slices (failing-first)

| Slice | What | Fails first | Depends | State |
| ----- | ---- | ----------- | ------- | ----- |
| R1 | Installed-plugin config import (bug) | `plugins/config/test/config.test.ts` (installed plugin config round-trips): export an installation with an installed plugin's config, import into a fresh home with the plugin installed: the value is set (today: unset); grants arrive pending | — | done: `config.import` previews and applies `plugins.installed.<id>.config` for a plugin installed here, reports `pendingGrants` with the `notre plugins enable <id> --grant …` a person runs; missing: the value is not checked against the plugin's own Schema before the write (the plugin manager checks it at load) |
| R2a | `portable.section` contract and the `layouts` section (docklayout) | `plugins/config/test/portable-sections.test.ts`: presets export → import equal; a device layout exports as the "Current layout" preset | — | done: `config.export` `sections` / `device` and `config.import` `sections` reach each owner through its own operations over the kernel (`plugins/config/src/sections.ts`), each section versioned, an owner that is off is skipped with the enable command; `notre config export --section …` / `--all` |
| R2b | `themes` section | `plugins/themes/test/portable.test.ts` (shared with themes-v2 T3) | themes-v2 T3 | open: asked for, it is skipped with why (no user theme is stored as data before T3; the theme in use travels as `web.theme`) |
| R2c | `packs`, `skills`, `compositions` sections | one test per owner, round trip and a skipped-section preview when the owner is off | R2a | done: skills (files round-trip, a credential-shaped file value redacted, skipped when the owner is off); packs (name + source, import installs through `packs.install` after confirm, a pack with no source is skipped with `notre packs export`; `apps/cli/test/config-export-all.test.ts` installs a pack on one scratch home and imports it on another); compositions (the active stored composition, imported as a `compositions.propose` proposal a person approves, never applied by the import: `plugins/config/test/portable-sections.test.ts`) |
| R4 | Profile diff kinds | `plugins/config/test/profiles.test.ts` (profiles.diff kinds): two profiles differing only by theme and one plugin produce two rows (today: one) | — | done: `ProfileDiffRow.kind` (`plugin`, `theme`, `layout`, `setting`), rows grouped in that order; `notre profiles diff` and the TUI print the kind; Settings › Profiles: `Compare` on every other profile opens what switching to it changes against the active one (the defaults when none applies), Plugins / Theme / Layout / Settings with `from → to` (GitHub's compare, VS Code's profile contents; `plugins/config/test/profiles-ui.effect.test.ts`, captures `apps/web/artifacts/profile-compare-*.png`, sheets `apps/web/artifacts/r61-port/sheet-compare-{1280,390}.png`); missing: an installed plugin's switch and the resolved theme token diff (themes-v2) |
| R5 | One export action on web, CLI and palette | `plugins/config/test/portable-ui.effect.test.ts` (scenes) and `plugins/config/test/portable-settings.system.test.ts` (1280 + 390 captures `plugins/config/artifacts/portable-*`) | R1, R2a | done: Settings › Export and import (config plugin island, VS Code Profiles' export/import: tick parts, Export, Download file / Copy share string; drop, pick or paste, preview part by part, untick a section, Apply), found from the palette by its section keywords; `notre config export --all`; General's old export/import box removed (one place); this device's own layout travels as the "Current layout" preset: the shell passes its layout device id in as the section's input (`IslandParams.device`), the island never reads browser storage; `notre config export --all --out` names each part it wrote and the byte size (`apps/cli/test/config-export-all.test.ts`, recording `apps/cli/artifacts/config-export-all.txt`) |

## 5. Blind council 2026-12-06 (per-question seats), verified

Q4 (portability): Sol 4, Opus 5.5, Flash 6. New claims
only, checked on main `wntxnksu`.

| # | Claim (seat) | Verdict | Evidence |
| - | ------------ | ------- | -------- |
| 9 | `config export --plugin x` still bundles every installed plugin's row and config (Sol, Flash) | ✓ | `plugins/config/src/service.ts:455` `selectedRows` is not filtered by the plugin selection |
| 10 | `plugins.directories` exported verbatim: machine paths leak; the profile path refuses them (Opus) | ✓ | `service.ts:481-484`; profiles refuse paths (`plugins/config/src/profiles.ts:76-101`) |
| 11 | Profile export does not run the config exporter's secret scrub (Sol) | ✓ | `plugins/config/src/profiles.ts:641` lists aliases only; no `SecretReferences.redact` on the profile document |
| 12 | Two portable formats (`notre1.`, `notreprofile1.`) with two redaction rules (Opus) | ✓ | `plugins/config/src/portable.ts:28-30`, `profiles.ts:45-48` |
| 13 | Import never installs a missing plugin: two passes by hand (Opus) | ✓ | install hints only (`service.ts:536-539`) |
| 14 | The backup archive omits profiles (Sol) | ✓ | `packages/runtime/src/backup.ts:8-10` lists `plugins`, `packs`, `skills`, `config`, `plugin-history`; no profiles directory |
| 15 | `--replace` always includes installation scope, even for a project-only export (Sol) | ⚠ | not traced |
| 16 | Theme screenshots named in `features.json` are absent (Opus, Sol, Flash) | ✗ | snapshot artefact: `apps/web/artifacts/themes/` holds them on main |

| #   | Decision | Status |
| --- | -------- | ------ |
| R8  | **One redaction rule for every portable document.** Config, profile, theme and pack exports run the same scrub (secret shapes, `*token`/`*password` fields) and the same machine-path refusal (paths become `<home>`-relative placeholders or are refused with the field named). | `PREFERRED` |
| R9  | **A plugin export is exact.** `--plugin` filters every section, installed rows and grants included. | `PREFERRED` (bug) |
| R10 | **Import may install, opt-in.** `config import --install` previews the missing plugins with source and integrity, installs them, then applies their config in the same run. | `PREFERRED` |
| R11 | Backups carry profiles. | `PREFERRED` (bug) |

| Slice | What | Fails first | Depends | State |
| ----- | ---- | ----------- | ------- | ----- |
| R9 | Exact plugin export | `plugins/config/test/config.test.ts` (a plugin export is exact): `--plugin a` export lists no row for installed plugin `b` | — | done: built-in switches, installed rows, configs and grants follow `plugins`; an installed plugin's id is a valid `--plugin`; plugin directories travel only in a whole export |
| R8 | Shared scrub and path rule | `plugins/config/test/profiles.test.ts` (profiles.export scrub): a profile with an `sk-…` value exports `secret:REDACTED_*` | — | done: the scrub: `profiles.export` runs `SecretReferences.redact` on the document it shares (own or resolved) and reports `redacted`; the machine-path rule: `config.export` writes an absolute `plugins.directories` path inside the home as `<home>/…`, leaves one outside it out and names it (`machinePaths`; the CLI and Settings › Export say so), and `config.import` puts the importing home back (`plugins/config/test/config.test.ts`); profiles already refuse paths; missing: `packs.export` and theme exports (themes-v2 T3) are not run through the same rule |
| R11 | Profiles in backups | `packages/runtime/test/backup.test.ts`: a home with one user profile restores it | — | done: `<home>/profiles` is one of the backed-up home directories |
| R10 | `--install` | `apps/cli/test/config-import-install.test.ts` on a scratch home | R1 | done: `config.import` `install` (CLI `--install`) previews each missing plugin with the source and version the document names, installs it through `plugins.install` on apply (switched off when it asks for permissions: a person grants), reports the content hash, then applies its settings in the same run; recording `apps/cli/artifacts/config-import-install.txt` |
| R12 | A picked theme that cannot paint says so (themes-v2 T13, council Q4 Flash) | `apps/web/test/config.effect.test.ts` (a picked theme no plugin draws says so under Appearance) | — | ◐ Settings › General › Appearance names it: with the Themes plugin off, the notice offers Enable (the off-plugin Enable button); with no plugin drawing it, it says to pick another; missing: the page itself (outside Settings) shows nothing, and a third-party theme's own plugin is not named while it is off (its contribution is gone) |

## 6. Where a settings change lands (owner question, 2026-12-06)

Today `config.set` and `plugins.enable` write the installation file unless a scope is named, a profile is never a write target, and the active profile sits above the installation, so editing a key the profile sets is written and silently masked.

| ID  | Decision | Status |
| --- | -------- | ------ |
| R13 | **Autosave, live, no draft** (VS Code and Chrome profiles; Opus and Sol both dropped their draft overlays). Undo replaces the draft: a per-layer change log with Undo last. | `DECIDED` (owner question, council 2026-12-06) |
| R14 | **A change lands where it wins.** The layer that already sets the key, else the key's natural scope, declared on its setting Schema: portable keys (model, approvals, plugin switches, agent settings) go to the active user profile, machine keys (paths, ports, accounts, installs, theme, keybindings) to the installation, the project only when chosen. With a built-in profile active, a portable write offers **Create profile and save** inline once (forks it, applies, activates), never a modal per toggle. Disagreement kept: Sol routes every portable key to the profile, Opus warns it bloats profiles. | `PREFERRED` |
| R15 | **The target shows before the write.** One "Saving to <profile> ▾" picker on Settings and Plugins; an origin chip per setting across default, installation, profile, project and thread; a write a stronger layer masks names that layer and offers to write there instead; the CLI echoes the target and takes `--scope installation|profile|project`. | `PREFERRED` |
| R16 | **Try a plugin or setting** for a session or a thread, then "Keep in <profile>?" (Opus: the thread layer; Sol: a session overlay cleared on restart). | `CANDIDATE` |
| R17 | **A change history, and Revert as a new change** (owner 2026-12-07: "do we have a history of changes? easy revert would be nice"). Every write (set, unset, import, `config.write`, revert, undo) is one entry: when, key, layer and profile, value before and after, who (the principal: a person, an agent) and how; `config.history` lists them newest first, filtered by key text, layer or profile; `config.revert { id }` puts one change's old value back as a new entry, refused when the value moved on since (the row then shows the value there now); Undo is "revert the newest set or unset nobody reverted". Retention is bounded: the newest 500 entries in `<dataDir>/config-history.json`. Settings › History draws it as VS Code's Timeline and Settings Sync activity (day groups, newest first) with Figma's "restore this version" as a new version | `DECIDED` (owner ask; visual council in [config README](../../plugins/config/README.md)) |

| Slice | What | Fails first | Depends | State |
| ----- | ---- | ----------- | ------- | ----- |
| S1 | A masked write says so | `plugins/config/test/config.test.ts`: with a user profile that sets `x` active, `config.set x` (installation) answers a `note` naming the profile and the fix (today: `note: null`) | — | done (test in `plugins/config/test/profiles.test.ts`, where the profile fixtures live): a write a profile, project, thread or the environment masks answers a note naming the winning layer and the `--scope` that writes there; the CLI prints it instead of the bare "effective value" line (`apps/cli/test/config-scope-profile.test.ts`, recording `apps/cli/artifacts/config-scope-profile.txt`) |
| S2 | `profile` is a write scope | `plugins/config/test/profiles.test.ts`: `config.set { scope: 'profile' }` writes the active user profile's document; on a built-in it fails with the Create profile hint | — | done: `config.set` / `config.unset` `scope: 'profile'` (CLI `--scope profile`) writes the active user profile's own file under `config`, validated as a profile; a built-in refuses with `notre profiles create <name> --extends <it>`, no profile with how to make one, a key a profile cannot carry with the installation |
| S3 | Natural scope on the Schema | `plugins/config/test/config.test.ts`: a setting declared `portable` lands in the active profile and one declared `machine` in the installation when no layer sets it | S2 | done (test in `plugins/config/test/profiles.test.ts`): `SettingInfo.saves` (`profile` for plugin switches and settings and approvals; `installation` for installation-only keys and the runtime's machine ones: plugin loading, directories, imports, `profile.default`); a write with no scope lands in the layer that already sets the key (the person's own profile, else the installation), else in `saves`; a built-in profile is never written; a built-in declares its machine fields (`machineSettings`: `web` theme, regions, status chips; `web-app` servers) |
| S4 | Saving-to picker and origin chips | `apps/web/test/config.effect.test.ts`: the settings page names the target, and a masked row names the winning layer | S1, S3 | done: Settings › General, every plugin form and Settings › Plugins open on `Saving to [<own profile> profile | This machine]` (shared `apps/web/src/web/views/save-target.ts`; VS Code's User / Workspace target, VS Code and Chrome profiles; [research](../../research/settings-save-target-2026-12-07.md)): Settings passes the pick to `config.set` / `config.unset`, Plugins to `plugins.enable` / `plugins.disable` `scope: 'profile'` (new: the plugin manager writes the switch under the active profile's `config`, `notre plugins enable <id> --in-profile`; the core switch refuses it with the enable-the-manager hint; `plugins/plugin-manager/test/profile-switch.test.ts`); with a built-in profile or none, `New profile` names one and `Create and use` runs `profiles.create` (extending the built-in) and `profiles.use`; each row's `Set in <layer>` line and the masked-write note name the origin; captures `apps/web/artifacts/saving-to-*.png`, sheets `apps/web/artifacts/r61-port/sheet{,-plugins}-{1280,390}.png`; council: Settings median 7.5 (Sol 8, Opus 7) |
| S5 | Undo last change | `plugins/config/test/config.test.ts`: `config.undo` restores the previous value in the layer written | R13 | done: `config.set` / `config.unset` remember what each write replaced in `<dataDir>/config-undo.json` (newest 100); `config.undo` (`notre config undo [--scope]`, MCP tool, palette) puts the last one back in the file it wrote, is not itself undone, and leaves a value changed by hand since alone with how to set it; missing: imports, `config.write` and profile edits through `profiles.*` are not in the log |
| S6 | Change history and Revert | `plugins/config/test/config.test.ts`: `config.history` lists each change newest first with layer, before → after and who; `config.revert` refuses a change whose value moved on and otherwise appends a revert entry; the history keeps the newest 500 | S5 | done: the log moved to `<dataDir>/config-history.json` (version 2, newest 500) and keeps every entry (Undo no longer pops); imports and `config.write` are logged too; `config.history` / `config.revert` on every channel (`notre config history [key]`, `notre config revert <id>`, MCP tools, page calls); Settings › History (`plugins/config/src/ui/history.ts`, URL state `p.history.key` / `p.history.layer`); captures `apps/web/artifacts/r66-memory/history-*.png`, sheets `sheet-history-{1280,390}.png`; missing: profile edits through `profiles.*` are not logged |

VISION line for the lead to add (§5, configuration): ◐ Every settings change is remembered with who made it and its old and new value, Settings › History lists them by day and Revert puts one back as a new change, never over a newer value. missing: profile edits through profiles.* are not in the history.

Resume here (2026-12-07, r66): R1, R2a, R2c, R4, R5, R8, R9, R10, R11, R17, S1–S6 done; slice ids name the decision they build; left: R12 (partial), R16 (candidate), packs and theme exports under R8's rule; R2b waits on themes-v2 T3.

- [ ] `config.import` puts the file back when the plugins it turns on cannot load, sections and installed plugins included (from ask `vdverxq3`). File rollback and deferred sections covered by config-refused.test.ts. Remaining work when the plugin manager can stage installs is to unwind new --install plugins on refusal without deleting user files. ^cfgmprt2
- [ ] A settings write cancelled during its live apply no longer leaves a value the plugins refuse in the file; today it stays, with its history row for `config.write` only (from ask `vdverxq3`) ^cfgstay2
- [ ] A plugin switch that overlaps a refused `config.set` cannot write the refused value back: the plugin manager's `transact` and `config.import` take the config write lock (from ask `vdverxq3`) ^cfgrace3
- [ ] A refused project setting puts `.notrecode/config.json` back byte for byte, so the project's trust is not asked again at the next start (from ask `vdverxq3`) ^trstfmt4
- [ ] A refused live apply also restores the resolved profile (`profileRef` in packages/runtime/src/profiles.ts) (from ask `vdverxq3`) ^prfref55
- [ ] Saving the default agent changes its model and its definition together or not at all: `agents.save` writes two settings, and a refused second one leaves the first (from ask `vdverxq3`) ^agtsave5
- [ ] A pairing whose server list cannot be saved keeps the earlier token of that name, and says the one-time code is spent (from ask `vdverxq3`) ^prtkn6sv

## Open work from the December 7 list

- [x] Settings › Export and import copy: one primary Download file, a preview with section names and no CLI text, no search bar there, "always included" for Settings — `797b6c0e5c`, `plugins/config/src/ui/portable.ts:324`; Settings count and CLI apply instructions checked by plugins/config/test/portable-ui.effect.test.ts and plugins/config/test/config.test.ts ^g65ak0p8

### Earlier decisions

- OW4. Export and import web copy (six items, incl. TUI ready signal) — r39-pending 17:50 (2026-12-06), VISION 10.129, `DECIDED` (lead's review of the owner's page)
