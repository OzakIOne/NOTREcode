# Marketplace, onboarding and publishing (2026-12-05)

Owner round 28, item 5: "a real marketplace: feature list + screenshots per plugin, discover, preview, quick install;
polish `notre setup` like Linear; a publishing story (GitHub, npm, custom registries, R2, atproto)". What the best
software does, what notrecode does today, and what to copy. Decisions live in
[plans/work/marketplace-plan.md](../plans/work/marketplace-plan.md). Anything marked _(recall)_ was remembered, not
re-read today (golden rule 19).

## 1. Store pages

### VS Code Marketplace and the Extensions view

Source: [Extension Marketplace docs](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace).

1. Anatomy: a left list (icon 42 px, name, one-line description, publisher, install count, Install button on the row)
   and an editor-area details page: header (icon, name, publisher, rating, Install / Enable / Disable / Uninstall),
   then tabs **Details** (README with screenshots), **Feature Contributions** (settings, commands, keybindings,
   languages, views it adds — generated from the manifest), **Changelog**, **Runtime status**.
2. Search box filters as you type; `@installed`, `@enabled`, `@disabled`, `@category:"…"`, `@recommended` and sort
   (`@sort:installs`) live in the same box and a filter menu.
3. Install is one click on the row; the button turns into a progress state, then into Disable/Uninstall. Restart
   prompts only when needed.
4. States: an empty search says "No extensions found" with the query; offline says so.
5. What notrecode takes: **Feature Contributions = `plugins.anatomy`** (operations, UI, CLI, settings it adds), the
   row-level install button, and the details page with tabs collapsed into sections on a phone.

### Raycast Store

Sources: [Raycast Manual — Extensions](https://manual.raycast.com/extensions), an extension page such as
[raycast.com/fernando_barrios/shottr](https://www.raycast.com/fernando_barrios/shottr).

1. Anatomy: a search-first list (icon, title, subtitle, author avatar, install count as an accessory), ⏎ opens the
   details: title, description, **commands it adds** (each with its own icon and subtitle), screenshots as a wide
   strip (2000×1250, 16:10), README, author, categories, "Install" as the primary action (⌘⏎ installs straight
   from the list).
2. Categories are a short fixed list (Developer Tools, Productivity, …) shown as small labels; the website groups the
   store by them.
3. Screenshots: one aspect ratio for all extensions, so the gallery reads as a uniform strip.
4. What notrecode takes: search-first with ⏎ opening the page, **"what it adds" listed as commands/panels before the
   prose**, the uniform 16:10 screenshot strip, categories as small labels.

### Obsidian community plugins

Source: [Obsidian Help — Community plugins](https://obsidian.md/help/community-plugins).

1. Settings › Community plugins › Browse: a modal with a search box, sort (downloads, updated, name), a left list of
   cards (name, author, downloads, one-line description) and a right README pane with Install, then Enable, then
   Options.
2. A plugin is installed then enabled: two clicks, each one visible. Restricted mode gates all of it.
3. What notrecode takes: list + README pane side by side on desktop, stacked on a phone; the explicit install → enable
   pair collapses into one click for built-ins (they are installed already).

### JetBrains Marketplace _(recall)_

1. Settings › Plugins: tabs Marketplace / Installed, a search with `/tag:` filters, cards with rating and downloads,
   a details pane with Overview, What's New, Reviews and Additional Info, and Install on the card.
2. What notrecode takes: the **Marketplace / Installed** split already exists as the Plugins settings page; Discover is the
   Marketplace tab.

## 2. Onboarding

### Linear

Source: [Linear onboarding teardown (Supademo)](https://supademo.com/user-flow-examples/linear).

1. Sign in → workspace (name, URL) → theme → **command menu taught before anything else** → optional GitHub and
   invites (skippable, never blocking) → drop into the app with a "get familiar" checklist that teaches by doing
   (create an issue, use ⌘K, set a priority). No celebration screen; the app is simply ready.
2. One question per screen, a big primary button, "Skip" always visible, progress implied by step count.
3. What notrecode takes: the order (account → first project → first thread), one question per step, skip everywhere,
   and the checklist that teaches by doing instead of a tour.

### Raycast onboarding _(recall)_

1. A short window sequence: hotkey choice, import from Spotlight/Alfred, a few recommended extensions with toggles,
   then "Try it" with ⌘K. Import from the tool you used before is the key step.
2. What notrecode takes: **import from the tool you used before** — accounts from DSH (`notre accounts import --from dsh`
   exists) — and a small "recommended plugins" step with toggles.

### t3code first run _(recall; `~/.references/t3code`)_

1. Opens straight into an empty thread list with "Add project" (folder picker) and the provider status; a missing CLI
   login is a banner with the command to run.
2. What notrecode takes: first project = pick a folder; the provider check is a banner with a copyable command.

### notrecode today

1. `notre setup` walks every plugin's onboarding steps (`plugins/plugin-manager/src/cli/setup-walk.ts`), with
   `--yes` for unattended runs; the web first-run card (`apps/web/src/web/views/onboarding-component.ts`) is a
   checklist of the same steps.
2. Missing: an explicit "import accounts from DSH" step at the top, "first project", "first thread" as steps of their
   own, and a finish line that drops you into the thread.

## 3. Publishing and sources

| Source              | Form a person types                    | Friction                                 | Versioning            | Notes                                                                                                                                                                                                        |
| ------------------- | -------------------------------------- | ---------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| npm                 | `name`, `@scope/name`, `name@1.2`      | account, 2FA, `npm publish`              | semver ranges         | `npm pack <spec>` already fetches any of them; [package.json dependency forms](https://docs.npmjs.com/cli/configuring-npm/package-json#dependencies) also accept git and tarball URLs.                       |
| GitHub              | `github:owner/repo#tag`                | none for a public repo: push a tag       | tag, branch or commit | No registry account; `plugins.update` follows a branch; lock pins the commit.                                                                                                                                |
| Tarball URL         | `https://…/x.tgz`                      | host a file anywhere (R2, S3, a release) | the URL               | `npm pack <url>` accepts it; integrity from the content hash.                                                                                                                                                |
| Local path          | `./plugin`, `/abs/path`                | none                                     | none                  | Development; already supported.                                                                                                                                                                              |
| JSR                 | `jsr:@scope/name`                      | GitHub OIDC from Actions, no token       | semver                | [JSR publishing](https://jsr.io/docs/publishing-packages): tokenless from GitHub Actions; npm compatibility layer at `npm.jsr.io`.                                                                           |
| vlt registry        | `name` with a registry URL             | account; standard `npm publish`          | semver                | [vlt public packages](https://www.vlt.io/blog/public-packages) _(page behind a bot check today; owner's screenshot r28-img6 says a free unauthenticated public mirror since 2026-11-18)_.                    |
| Custom npm registry | `--registry <url>` (Verdaccio, GH Pkg) | self-hosted or token                     | semver                | npm's `--registry` flag; the install op would pass it through.                                                                                                                                               |
| R2 / S3             | a tarball URL                          | a bucket and an upload                   | the object key        | Same as a tarball URL; a `publish --to r2` would upload `npm pack` output.                                                                                                                                   |
| atproto / Bluesky   | `at://did/…/app.notrecode.plugin/…`    | a Bluesky account; a record per release  | record per version    | A lexicon record pointing at a tarball URL + integrity gives a decentralized, signed index; [@atproto/lex](https://www.npmjs.com/package/@atproto/lex) generates types. Discovery = a feed of those records. |

What notrecode does today: `plugins.install` accepts a local directory, a git URL (`github:`, `git+…`, `….git`) and
`npm:<spec>` (`plugins/plugin-manager/src/sources.ts`). A bare `my-plugin`, `@scope/name` and an `https://…tgz` URL are
refused or misread as git.

## 4. Element table

| Element                      | Best at                        | notrecode today                                          | Verdict                                                                             |
| ---------------------------- | ------------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Search-first list            | Raycast, VS Code               | Discover has no search                                   | **copy**: search box on top, filters by name, pitch, features, tags                 |
| Category filter              | Raycast labels, VS Code `@cat` | Plugins page has area chips; Discover none               | **copy**: area chips (the Settings categories) as a single-select row               |
| Card                         | VS Code row, Obsidian card     | a bare name + on/off chip                                | **copy**: glyph, name, pitch, feature count, state, one-click switch on the card    |
| Install from the card        | VS Code, Raycast ⌘⏎            | only on the detail page                                  | **copy**: the card's button enables (or turns off) without opening the page         |
| Details: what it adds        | VS Code Feature Contributions  | `plugins.anatomy` exists, shown only in Settings         | **copy**: "Adds" section from `plugins.anatomy` (panels, commands, CLI, settings)   |
| Details: screenshots         | Raycast strip                  | docs projection only, never in the app                   | **copy**: a horizontal 16:10 strip, phone shot beside it                            |
| Details: features            | (none does this well)          | `features.json` per plugin, only in docs                 | **ours**: the features list with surfaces, from the same file                       |
| Preview before switching off | (none)                         | `plugins.impact`                                         | **ours**: the confirm line names what goes off with it                              |
| Catalog availability         | every store is online          | "no catalog in this build"                               | **fix**: the build carries its catalog (generated), never a docs-build dependency   |
| Ratings, installs, reviews   | VS Code, JetBrains, Obsidian   | none                                                     | **skip** for now: no registry to count; revisit with a public index                 |
| Onboarding order             | Linear                         | `notre setup` walks every plugin's steps in plugin order | **adapt**: accounts (import from DSH) → first project → first thread, then the rest |

## 5. What none of them do that notrecode needs

1. The same catalog on every channel: `notre plugins discover`, the web Discover page and an agent's `plugins.catalog`
   tool read one source.
2. Proof per feature: each feature links the test and the screenshot that prove it.
3. Off-by-default plugins that spend tokens say so on the card before the switch.
