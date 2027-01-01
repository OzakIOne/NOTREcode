---
work: plan
id: cmpr4sze
workstream: rcjhw814
short: Component-reuse
audience: internal
---

# Reuse the kit's components instead of new ones

The owner asked (ask `0p97w6zs`) that we always reuse a component we already have rather than inventing a new one,
since the ui kit and several plugins already hold the right one. The question came from the question card's large
view, which drew its own "Attach files" button and text field beside a composer that exists for exactly that.

A read-only audit on 2027-01-01 (Grep and Read over `apps/web/src` and `plugins/*/src/ui`, no tests, builds or
servers) ranked 20 findings, named the kit component each one should use, and said what
`tooling/tree-rules/test/kit-reuse.test.ts` catches today: a copied CSS class, never a new element, a private helper or
a wrong call of the right component. The report is kept at `.tmp/component-reuse/2027-01-01/report.md` in the workspace
of thread `ae2be877`, ignored by version control.

Order: the rule first, so a new copy fails while the old ones are worked off; then the S items, one revision each; then
the M and L items, after the owner has looked at the S batch on screen.

- [x] Rule: `kit-reuse.test.ts` moves from copied CSS to element rules (9 patterns), adds a capped ghost-button signature, a kit-duplicate scan and `no-restricted-imports` for markdown and clipboard; M, not visible. Done: 8 element rules, the known sites listed (fleet run ddc47569d2ea718b). (ask 0p97w6zs) ^v9tq2kx6
- [x] Question large view: pass `onFile` to `QuestionAnswer.composer` and drop its own "Attach files" tray; built in thread `1972c4b6`'s question-card pass. Done: the large view passes onFile to QuestionAnswer.composer and its own Attach files tray is gone, landed with the question-card pass (main ca24acafb36f). (ask 0p97w6zs) ^q7kx2m9b
- [x] One `PluginComposer.attach` control for the question, the annotations layer and the mockup, the paperclip becoming the `+`. Done: the kit's `PluginComposer.attach` draws the round `+`; the question form, the annotations card and the mockup's comment row call it, and the mockup's paperclip is gone (revision `txooqyzttvvq`, handover `1f87f57025075019`, unit `0e006cc0d3d44126`). (ask 0p97w6zs) ^a8jd3wq5
- [ ] Pictures of the shared attach button on the three screens, 1280×800 and 390×844, before (main) and after: the mockup's pair is in `.tmp/component-reuse/2027-01-01/a8jd3wq5`; the question card's system test is quarantined, the gallery clips a phone scene to its island and lists beside the frame at 1280, and annotations declares no scene and captures at 1280×860; starts when that test leaves quarantine or the gallery gains an annotations card with a plain-viewport capture. (ask 0p97w6zs) ^k3n7xr2q
- [x] Status box subagent list: `go`, `open` and `primary` become `buttonClasses.iconSm`/`secondarySm`/`primarySm` (turn-subagents.ts:710-835); S, visible. Done: the three copies gone, only `goSlot`'s `flex: none` and `alignSelf: center` left, the ghost cap 106 → 105 (revision `nzpvuxltoxrk`, handover `5ee24de5e7b4d22b`, unit `ed87e0c455ab0512`). (ask 0p97w6zs) ^s9bw4kd2
- [x] Hand-made dialog closes on `closeButton`, after a look at which of the 33 `iconMasks.close` files are dialog closes (artifacts media, clone dialog, comments); S, visible. Done: 6 dialogs on `closeButton`, 12 known left (handover c29f2b54199e0324). (ask 0p97w6zs) ^d6fx2jw9
- [x] pr-cockpit Write/Preview and plugin-manager steps tabs on `tabStrip`; memory, presence and sessions counts on `CountBadge.pill`; S, visible. Done: both rows draw `tabStrip.list`/`tabStrip.tab`, keeping their roles, ids and keys, and three hand-made count badges became the kit's pill (revision ovvzymyy, handover e7fc65657e256290); the phone chip's number stays quiet text, because a filled pill beside the faces read as a second avatar. (ask 0p97w6zs) ^b3mt6ys8
- [x] "Reading…" paragraphs on `PanelParts.loading` (projects overview, side chat, inspect-panel; 9 files); S, visible. Done: nine waiting paragraphs on the kit's skeleton, the words kept as its label and every `data-*` hook kept (revision qnmxsxln, handover b82295541058d2c9). (ask 0p97w6zs) ^y5rc8tb3
- [ ] The other waiting paragraphs on `PanelParts.loading`: about 45 sites in `plugins/*/src/ui`, each a whole panel or region body; each keeps its own words as the label, a sentence naming its read; S, visible. Pass 1: 20 files, 25 sites (revision suszwxys, handover cf86f72a857db04d). (ask 0p97w6zs) ^w8d2k7mn
  Pass 2: 25 files, 26 sites (sxykqqot, f6dd720b89c00840). Left: device setup's download block, the phone lock, the workspace's spinner row, the diff's gap row.
- [ ] Side chat island: delete it if the side-thread column replaced it, otherwise `PluginComposer`, `markdownNodes` and `Identity`; S–M, visible. (ask 0p97w6zs) ^e7nc4vb9
- [x] Private empty paragraphs on `PanelParts.empty`, or one shared `emptyLine` class (17 files); S–M, visible. Done: six whole bodies on the kit's empty state (agents editor, context column, settings history, the AI accounts detail pane and its models table, a project page with no tab); popups, section one-liners, board columns and inline `none` rows stay as they are (handover `eae130779ee2ecb6`, unit `91f945bf26741ffd`). (ask 0p97w6zs) ^n7qh4gk2
- [x] pr-cockpit, artifacts and threads clipboard code on `copyText`/`copyRich`; S, not visible. Done: pr-cockpit's two link copies on `copyText`, its helper deleted, the timeline's image probe on the kit's new `RichCopy.available` (artifacts' media already went through `ImageActions.copy`); the one image-only copy (threads `image-actions`) stays in the rule's known list, with its reason (revision qqvllmovzvyw, handover f9ba35ac3f328244). (ask 0p97w6zs) ^k4vm9cz3
- [ ] One shared `PanelParts.emptyLine` for the empties that stay one line: a search popup or hover card, a section's line under its own header, a board column, a settings note (projects overview, launcher, models picker, dsh-sessions, notreui's board, thread-list search, secret-stores, inspect, plans); starts when `packages/web-plugin/src/panel.ts` frees up, since the class lives in the kit panel module the plan's other executor edits. S, low visibility. (ask 0p97w6zs) ^e4nk3x7a
- [ ] Kit-internal twin: `searchField` (search-field.ts) duplicates `panelClasses.search` (panel.ts); keep one of the two, migrate its callers, and make kit-reuse.test.ts scan the kit itself for such twins; S (ask 0p97w6zs) ^k7wd3nx5
- [ ] Comments on a thread message: `PluginComposer` fields, `anchoredPanel` or the ui-kit Popover, `closeButton` (comments message.ts:193-697); M, visible. (ask 0p97w6zs) ^c3vn8rt4
- [ ] Mockup and visual-review comment fields on `PluginComposer`, and attachments in the visual review like the question and mockup; M, visible. (ask 0p97w6zs) ^m5gt9hc7
- [ ] Delete `compactAge`, route its 8 users and the 11 private "… ago" helpers through `TextKit.age`; M, visible. (ask 0p97w6zs) ^w3yk8fm2
- [ ] Context column: `iconButton`, `copy`, `factAction`, `rowAction` and `action` on `buttonClasses` (context-column-component.ts:532-983); M, visible. (ask 0p97w6zs) ^x2fr6ny8
- [ ] Thread timeline: Retry on `buttonClasses.ghostSm`, the fold heads on `foldLine` or one shared fold-head class (timeline-component.ts:1475-2250); M, visible. (ask 0p97w6zs) ^t4hm7pz3
- [ ] Review, code-viewer, file-line, annotation-list, team and plan comment fields on `PluginComposer`; M, visible. (ask 0p97w6zs) ^r6wp2ks8
- [ ] One kit search class (merge `searchField` and `panelClasses.search`), every `type=search` input through it (about 20 private classes); M, visible. (ask 0p97w6zs) ^h8sb3nq7
- [ ] device-cockpit menu and docklayout `menuPopover` on `@notrecode/web-plugin/menu`; M, low visibility. (ask 0p97w6zs) ^f8wk3pd5
- [ ] Artifacts media viewer, plugin-manager shot gallery and the visual review's zoom on `ImageGallery`/`image-zoom`; L, visible. (ask 0p97w6zs) ^g9pz5rt6
- [ ] PR cockpit markdown on `@notrecode/web-plugin/markdown`, with the PR's own needs as options; L, visible. (ask 0p97w6zs) ^p2dk7hx4
- [ ] The ghost-button recipe in the remaining view files, on `buttonClasses`, file by file after s9bw4kd2, x2fr6ny8 and t4hm7pz3; L, visible. waits:v9tq2kx6 (ask 0p97w6zs) ^j2nz7cw4

Unverified in the audit: whether the side chat island is still reachable, which of the 33 `iconMasks.close` files are
dialog closes rather than a chip's remove, and the ui-kit adoption counts (a single-line import regex only).
