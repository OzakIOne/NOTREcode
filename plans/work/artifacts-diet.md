# Artifacts diet: one capture set per feature, WebP lossless

Status: `DECIDED` 2026-12-12 for §1 and §4 (owner ask). Nothing is built yet; every number below was measured on
`main@origin` at `877e513e` and on a fleet host for the format table.

Owner: "we are supposed to only keep screenshots for each feature right now (like dshfiles does), not all screenshots
taken from the start of the repo" and "PNG isn't mandatory, use the best format: compress best while keeping as much
quality as possible". Today `apps/*/artifacts` is **223.68 MiB / 4 396 files**; `apps/web/artifacts` alone is 1 306
entries (181 folders, 1 125 files) and 220.0 MiB of PNG.

## 1. The rule

1. A committed capture proves **one** feature, at the path that feature's `plugins/<plugin>/features.json` names
   (`proof.kind: screenshot`, `evidence.web.screenshots`, `evidence.cli.recordings`), or at the path the derivation
   owns: `plugins/participants/artifacts/scene-participants-phone-390-dark.png` (scene index), `plugins/agent-mail/artifacts/agents-send-tasks-session.txt` (proofs index),
   `plugins/agent-mail/artifacts/agents-send-tasks-session.txt`. No second copy of the same screen.
2. A round, date or dogfood folder is history: git keeps it, the working tree does not.
3. The model is `~/dev/dshfiles` `docs/plugin-screenshots.md`: one capture per UI feature, named after the feature id,
   embedded by the plugin README, refreshed only after a significant UI change, budget 400 KB (its gate fails at 1 MB).
   dshfiles today: 318 screenshots, 36.5 MB, median 106 KB.
4. `NOTRECODE_SCREENSHOTS=1` writes to a committed path only when a `features.json` names that path; every other picture
   goes to `.tmp/captures/<suite>/` (already ignored), so no suite can grow the tree back.
5. Format: WebP lossless (§4). PNG only where a tool cannot read WebP.

## 2. Inventory (main today)

| app | entries | files | PNG | MiB now | KEEP | PRUNE | REWIRE | test-only |
| --- | ------: | ----: | --: | ------: | ---: | ----: | -----: | --------: |
| web | 1 306 | 3 377 | 3 203 | 221.92 | 868 / 54.11 | 886 / 55.50 | 526 / 45.62 | 1 097 / 66.69 |
| cli | 293 | 841 | 0 | 0.98 | 737 / 0.82 | 29 / 0.07 | 68 / 0.06 | 7 / 0.01 |
| tui | 57 | 178 | 0 | 0.81 | 0 / 0 | 106 / 0.47 | 2 / 0.00 | 70 / 0.31 |

`KEEP` is per **file**, not per folder: a `features.json`-named picture inside `themes/` stays and its neighbours go.
Classified by grepping every path fragment under `apps/*/artifacts` across the tracked tree (9 617 files): a capture is
kept when `plugins/*/features.json`, `docs/catalog/*.md`, `plugins/plugin-manager/src/marketplace.gen.json`, the scene
index or the proofs index names it. `TEST` means only a `*.system.test.ts` writer names it, `REWIRE` only a
plan/doc/skill/report, `PRUNE` nothing at all.

Web KEEP detail: 477 feature pictures 29.59 MiB, 211 scene captures 17.70 MiB, 98 generated proofs 5.61 MiB, 11
tooling-owned 1.21 MiB, 71 stamps 4.5 KiB.

## 3. Prune list

149 folders go **entirely** (104.33 MiB; 129 in `apps/web/artifacts`, 20 in `apps/tui/artifacts`), among them the round and session snapshots the owner named:

| folder | MiB | why |
| --- | --: | --- |
| `redesign/` | 10.17 | one test's phase captures; nothing names them |
| `dogfood-2026-12-05/` | 8.89 | dogfood session, referenced by its own reports |
| `panels-look/`, `panels/` | 12.23 | older panel sweeps, superseded by scene captures |
| `r45-daily/`, `improve-r85/` | 6.99 | daily-round snapshots, docs only |
| `regions-r85/`, `g2-quality-zoom/`, `chrome-r13/`, `r51-agents/`, `budgets-r85/`, `r44-header/` | 12.69 | rounds no file references |
| remaining 137 folders | 53.36 | same rule: no `features.json` names them |

52 web folders keep only the named pictures and lose **31.49 MiB** inside (`polish/` 4.26, `r66-memory/` 3.44,
`themes/` 2.35, `r75-ui/` 2.18, `r49-comments/` 2.18, `r54-review/` 1.94, …). The 1 125 top-level web files lose 618 of
them (32.59 MiB): un-referenced one-off shots such as `regions-*`, `r33b-*`, `u4-*`, `u5-*`, `w18-*`, and every
duplicate `phone-*`/`desktop-*` shot the feature map does not name. `apps/cli` and `apps/tui` lose another 0.35 MiB.

TUI: 178 snapshots, none named by a `features.json`, all written under `NOTRECODE_SCREENSHOTS=1` and never read back.
They go, and TUI features owe their named pair to [17-verification-debt](../17-verification-debt.md) instead of
carrying unreferenced files.

## 4. Format

20 real captures from the KEEP set: 7 scene desktop, 3 scene phone, 10 feature captures, desktop 1280 and phone 390,
dark and light, code, charts and photo-heavy themes. Run on a fleet host (x86-64, 12 cores), tools from nix
(`nixpkgs#oxipng`, `nixpkgs#libwebp`, `nixpkgs#libavif`, `nixpkgs#imagemagick`), SSIM `magick compare -metric SSIM`
against the committed PNG, scratch dir removed afterwards.

| candidate | bytes | ×PNG | SSIM min | SSIM mean |
| --- | --: | --: | --: | --: |
| PNG as committed | 3 537 681 | 1.000 | 1.0000 | 1.0000 |
| PNG re-encoded `oxipng -o max --strip safe` | 2 777 448 | 0.785 | 1.0000 | 1.0000 |
| **WebP lossless** `cwebp -lossless -z 9` | **1 545 428** | **0.437** | **1.0000** | **1.0000** |
| WebP `-q 95` | 1 625 032 | 0.459 | 0.9947 | 0.9984 |
| WebP `-q 90` | 1 329 060 | 0.376 | 0.9935 | 0.9980 |
| AVIF `-q 90 -y 444` | 1 410 800 | 0.399 | 0.9957 | 0.9990 |
| AVIF `-q 80 -y 444` | 1 153 293 | 0.326 | 0.9943 | 0.9984 |
| AVIF `-l` (lossless) | 5 801 636 | 1.640 | 1.0000 | 1.0000 |

**Pick: WebP lossless.** It is 2.29× smaller than the committed PNG with pixels identical to it (SSIM 1.0000 exactly,
so "as much quality as possible" is not a compromise); every lossy mode saves only another 6–14% and gives up 0.5–0.7%
SSIM, worst on glyph edges, which is most of what these captures show. AVIF lossless is *worse* than PNG (1.64×) and
AVIF lossy is not a documented GitHub attachment type.

GitHub renders it: [GitHub changelog, 2025-08-28](https://github.blog/changelog/2025-08-28-added-support-for-webp-images/)
(WebP renders inline for repository blobs, issue/PR/discussion comments and gists). Browsers: [caniuse
webp](https://caniuse.com/webp) ~97.4% globally. Our docs site already copies `.webp` (`docs/src/starlight.ts:34`).

Converter: Playwright writes PNG/JPEG only, so the writers convert. **No new dependency**: `sharp` 0.35.5 is already a
direct dependency of `@notrecode/artifacts` (`plugins/artifacts/src/image.ts` loads it and already emits `webp`), and
`@notrecode/artifacts` is a dependency of `apps/web`. The step is `sharp(bytes).webp({ lossless: true, effort: 6 })`
behind one exported helper, so verification, the scene suite and the web suites share it.

## 5. Pipeline and checks

| Site | Change |
| --- | --- |
| `apps/web/test/dev-session.ts` (`shoot`), `apps/web/test/scene-captures.ts`, `verification/src/proofs/main.ts`, `verification/src/scratch/drive.ts`, the TUI capture helpers | write WebP through the shared helper; commit only paths a `features.json` names, else `.tmp/captures/<suite>/` |
| `packages/web-testing/src/screenshot-write.ts` | keep the 0.1%-pixel rule, but decode both sides with sharp instead of its private PNG decoder |
| `tooling/capture-freshness/freshness.ts` | scene path `…-dark.webp`; new rules: every file under `apps/*/artifacts` must be named (features/scene/generated/stamps) or the check fails with the folder, its size and "delete it or name it"; a `.png` capture fails with its retake command |
| `verification/src/features/check.ts` | drop the `.png`-only `pngSize`, accept `.webp` via `imageSizeOf` (`plugins/artifacts/src/image-size.ts` already parses RIFF/VP8/VP8L/VP8X) |
| `verification/src/checks/web-screenshots.ts` | inventory extensions follow the writer |
| `verification/src/proofs/plan.ts`, `verification/features/generated.json`, `tooling/regen` + `marketplace.gen.json`, `docs/catalog/*.md`, `plugins/*/features.json` | regenerate the `.webp` paths (`node --run proofs:generate`, `node --run regen`) |
| `tooling/land-line/classify.sh` + README | `*.png` conflict rule becomes `*.png\|*.webp` |

## 6. Expected size

| step | web | cli | tui | total |
| --- | --: | --: | --: | --: |
| today | 221.92 | 0.98 | 0.81 | 223.68 MiB |
| after prune + rewire | 54.10 | 0.82 | 0.00 | 54.93 MiB |
| after WebP lossless (×0.437) | 23.64 | 0.82 | 0.00 | **24.47 MiB** |

That is 9.1× less, 1 605 files, and every remaining picture is one feature's current capture.

## 7. Slices (one landable revision each)

1. `chore(artifacts): drop the round and session captures` — delete the 149 folders and the 656 top-level files
   (168.75 MiB), retarget every writer (§5) to `.tmp/captures` for unnamed paths. Check: `node --run captures:check`
   green, `node --run features:check` green, one `NOTRECODE_SCREENSHOTS=1` suite run leaves `jj status` clean.
2. `docs(plans): rewire the captures only old plans name` — the 526 `REWIRE` files (45.68 MiB) and the references that
   kept them, one plan/doc/skill per revision's worth. Check: `node --run captures:check` reports nothing un-named.
3. `feat(captures): write WebP lossless, not PNG` — the shared converter plus the four writers, `features:check`
   accepting WebP, `screenshot-write.ts` diffing decoded pixels. Check: a scene re-capture writes `.webp`, the gate
   rejects a stray `.png`, `node --run features:check` green on the converted set.
4. `chore(artifacts): re-encode the kept captures` — 797 PNG → WebP, stamps untouched, `regen` + `proofs:generate`.
   Check: 54.10 → 23.64 MiB, `node --run captures:check` and `features:check` green.
5. `feat(artifacts): fail the gate on an un-named or PNG capture` — the two new `captures:check` rules with their
   failing-first tests. Check: a planted `apps/web/artifacts/x/y.png` fails, the clean tree passes.
6. `DEFERRED` — move each plugin's captures next to it (`plugins/<plugin>/docs/screenshots/<feature-id>.webp`, dshfiles
   layout) once §1 has held for a round: the rule is the same, only the paths move.
