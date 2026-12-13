# Which starred tools keep our Markdown structurally correct, and what do we adapt? (2026-12-08)

Owner, 2026-12-08: "check my GitHub stars with the starboard token … see if we starred tools that lint .md files or
make them type-safe, related to skills or AGENTS.md; we have lots of markdown and need it to stay structurally
correct in places." This is the inventory and the pick; it changes no check by itself.

## Corpus read, 2026-12-08

1. `secret get starboard-api-token` resolves (item `global/starboard-api-token`, unaliased) but GitHub answers
   `401 Bad credentials` after `secret pull`; the token is stale, not a lookup mistake. Not used.
2. Fallback: the owner's public stars, `gh api users/astahmer/starred --paginate` as the logged-in `astahmer`
   account. **5,258 starred repos** read at `main@origin ff54186e` (Starboard's last snapshot had 5,227 on
   2026-11-25, so the corpus is current).
3. Filter: name, description and topics for markdown lint, front matter, MDX/content typing, AGENTS.md/SKILL.md
   validation and docs structure. 60 keyword hits, ~40 read by hand: most are converters, docs frameworks or note
   apps, which is why the table below is short.

## Candidates

`adopt` takes the tool, `adapt` takes the idea into `tooling/agents-md`, `reject` is no action.

| repo                                                                                                              | stars         | what it does, in its own terms                                                                                                                                                                                                                 | call                                                                                       |
| ----------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [itsthecsguy/ratchet](https://github.com/itsthecsguy/ratchet)                                                     | 477           | "Typecheck your skills": `SKILL.md` front matter (E006), name vs directory (W109), dead globs (W108), broken links (W105), stale paths and scripts (W103), cross-file contradictions (E005/W106), plus a baseline file and a `.ratchet/ignore` | **adapt the lint core**; reject the hook layer                                             |
| [sdorra/content-collections](https://github.com/sdorra/content-collections)                                       | 1,205         | Markdown/MDX/YAML globs decoded through a Zod schema into typed collections, validated at build                                                                                                                                                | adapt the idea; reject the package                                                         |
| [zce/velite](https://github.com/zce/velite)                                                                       | 826           | Markdown/MDX/JSON into a data layer with a Zod schema                                                                                                                                                                                          | reject: same idea, heavier, our docs site is Starlight                                     |
| [HiDeoo/zod-matter](https://github.com/HiDeoo/zod-matter)                                                         | 30            | Typesafe front matter in under 1 kB                                                                                                                                                                                                            | reject: we already read front matter without a dependency                                  |
| [lycheeverse/lychee](https://github.com/lycheeverse/lychee)                                                       | 4,189         | Fast Rust link checker, external URLs and anchors                                                                                                                                                                                              | defer: network + flaky, only as a periodic manual run                                      |
| [remarkjs/remark](https://github.com/remarkjs/remark) + [unifiedjs/unified](https://github.com/unifiedjs/unified) | 9,054 / 5,055 | Markdown AST pipeline (mdast, plugins)                                                                                                                                                                                                         | reject for now: the regex walk is tested and dependency-free; port only if it gets fragile |
| [iannuttall/dotagents](https://github.com/iannuttall/dotagents)                                                   | 711           | One folder for hooks, commands, skills and AGENTS/CLAUDE.md files, synced per harness                                                                                                                                                          | reject: `.agents/skills` already is the one folder                                         |
| [shadcn-ui/lint](https://github.com/shadcn-ui/lint)                                                               | 3,834         | Agent-first linter for Tailwind design systems, "rules agents can verify"                                                                                                                                                                      | reject: design tokens, not markdown; the rules-as-data shape is worth remembering          |
| mdx-js/mdx, next-mdx-remote, mdx-bundler, hipstersmoothie/mdx-tsc                                                 | 3k–20k        | MDX authoring and typechecked MDX                                                                                                                                                                                                              | reject: docs are Starlight markdown, nothing renders MDX from the repo                     |
| gray-matter, tablemark, markdown-toc                                                                              | 100–4.5k      | Front matter parser, table generator, TOC generator                                                                                                                                                                                            | reject: no need, and the plans tables are hand-written on purpose                          |

Not starred at all: `markdownlint`, `remark-lint`, `vale`, `textlint`, `proselint`. So a second markdown linter is
not something the owner already uses; the corpus points at **agent-instruction linters**, not prose linters.

## What notrecode runs today

| check                                 | what it validates                                                                                                                                                                      | source                                                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| link walk + skills index              | every relative link and anchor in `AGENTS.md`, `PRINCIPLES.md`, `.agents/skills/**/*.md` and live `plans/**/*.md`; `AGENTS.md` §Skills lists exactly the `.agents/skills/` directories | `tooling/agents-md/agents-md.ts:64-187`, real-repo test `tooling/agents-md/test/agents-md.test.ts:151-186` |
| `node --run plans:check`              | work front matter (`work:`, `id:`), unique ids, `workstream:`/`phases:` references, `Changelog:` trailer on pending revisions                                                          | `tooling/plans-check/main.ts`, `plugins/workstream/src/check.ts`                                           |
| `node --run docs:check`               | generated `docs/reference/*.md` and `docs/reference/catalog.json` match the registry (they are gitignored and rebuilt, `.gitignore:14-17`)                                             | `docs/src/main.ts:17-18`                                                                                   |
| `node --run features:check`           | the feature registry, and the `VISION.md` line each recorded feature cites                                                                                                             | `verification/src/features/main.ts`                                                                        |
| Starlight `starlight-links-validator` | broken internal links and anchors in **site pages** during `docs:build`                                                                                                                | `docs/package.json:28`                                                                                     |

Measured on `main@origin ff54186e` with `AgentsMd.links`/`AgentsMd.anchors` themselves (847 tracked `.md`):

1. **docs/ is unchecked.** The walk covers 61 skill files and 42 live plan files; `plans/work/**` counts as archived
   snapshots and is skipped on purpose, and `docs/**` (360 files, 415 relative links) is in neither the walk nor
   Starlight (research notes are not site pages). 18 dead links, all under `docs/research/`: retired plans named as
   links (`../../plans/work/additions-2026-12-04.md`, `queue-2026-12-05.md`, `plugin-ui-kit-and-slots.md`), sibling
   notes that no longer exist (`memory-hygiene.md`, `next-twenty-e8.md`), and one link whose relative path is wrong
   (`removals → web-load-and-fetch.md`, the file is `plans/work/web-load-and-fetch.md`).
2. **Skill front matter has no schema.** 27/27 are green today (`name` == directory, `description` present, longest
   description 751 chars), keys seen: `name`, `description` (27), `disable-model-invocation` (2), `license` (1),
   `metadata` (1). Nothing enforces any of it, so a new skill with a typo in `name` or a missing `description` lands
   silently.
3. **Stale path and script mentions are everywhere.** 1,436 backticked repo-path mentions in 465 files; 116 distinct
   ones do not resolve as written, mostly archived plan names cited by research notes and skills
   (`plans/work/quality-web-*.md` in `quality-session/references/last-sessions.md`,
   the foldkit theme file in `plans/09-decisions.md`). Historical prose, so a check needs ratchet's
   baseline idea rather than a purge.
4. **VISION format is nearly regular.** 488 numbered lines, all with a status glyph (`VISION.md:13`), but 61 `○`/`◐`
   lines carry no `missing:` clause although `AGENTS.md` plans rule 2 asks for one, and 2 numbered lines carry a
   markdown link in a file that says it is link-free. Also needs a baseline first.
5. **Plans are the covered case**: front matter, references and trailers already fail `plans:check`. A queued change
   (`61ec48a6ceef`, l-r99-lessons) adds the `## Lessons` section format and the docs-only tree guard, so the next
   markdown format work should extend `tooling/agents-md`, not start a tool beside it.

## Top pick

**Adapt ratchet's lint set into `tooling/agents-md`, scoped to the files no check reads today.** No second tool, no
new dependency, no hook binary.

1. Skill front matter schema (ratchet E006/W109) decoded with an Effect Schema, reusing the front matter reader that
   `plugins/workstream/src/markdown.ts:137` already has (private today; export it). This is the content-collections
   idea without the content layer: the schema lives next to the check.
2. Extend the existing link walk to `docs/**/*.md`, skipping `/`-routes, `:line` prose refs and gitignored targets
   (the walk already has an ignore check, `tooling/agents-md/gitignore.ts`). The 18 dead links get fixed, not
   baselined: a dead link in a research note is the same breakage as one in a plan.
3. Later, ratchet's `baseline`/`.ratchet/ignore` semantics for the noisy families only (stale path mentions, VISION
   `missing:`), as one `tooling/agents-md/baseline.json` the check prints from `--write` and fails on when a finding
   is not in it. Never for links.
4. **Rejected from ratchet**: the harness hook layer (`PreToolUse` for Claude, Codex, Cursor, Copilot, OpenCode…).
   It is a second rule system next to `AGENTS.md` plus `project-checks`, and it re-implements, per external harness,
   the guard seam operations already own. If hook-time enforcement is ever wanted it is a plugin contribution on our
   own seam, not a vendored 4 MB binary.

## First slice (small, failing-first)

1. Export the front matter reader from `plugins/workstream/src/markdown.ts`; no behavior change, its tests stay green.
2. `AgentsMd.skillFrontMatter(text, directory)` and `checkSkills` in `tooling/agents-md/agents-md.ts`: `name` equals
   the directory, `description` present and ≤ 1024 chars, keys limited to the five seen today. Failing-first fixture:
   wrong `name`, missing `description`, unknown key; then the 27 real skills pass.
3. Add `docs/**/*.md` to the real-repo walk in `tooling/agents-md/test/agents-md.test.ts:151`; fix the 18 dead links
   (most become code text, the retired-plan ones point at the file that actually holds the content, or are dropped
   with the sentence). Failing-first: a temp-repo case proves a dead `docs/` link fails the check.
4. Lane: `tooling/agents-md/test/*.test.ts` is already a tree guard (`plugins/project-checks/src/tree-guards.ts:38`)
   and l-r99-lessons makes a docs-only change run it, so this lands in the unit lane with no new script.

## Deferred

1. External URLs (`lychee`): periodic manual run only; CI must not depend on the network.
2. VISION `missing:` clause and link-free rule: baseline first, then a check that fails only on a new line.
3. Stale repo-path and `node --run <script>` mentions: baseline file, one family at a time (`plans/…` first).
4. mdast/remark as the parser: only if the regex walk starts producing wrong answers; today 1,934 links and 61 files
   are read correctly.

Verified: `gh api users/astahmer/starred --paginate` → 5,258 repos; two `node` measurement passes over the tree with
`AgentsMd.links`/`AgentsMd.anchors` (18 dead docs links, 27/27 skill front matter green, 116 distinct stale path
mentions, 488 VISION lines / 61 without `missing:`). Unverified: the Starboard token (401) and any external-URL health.
