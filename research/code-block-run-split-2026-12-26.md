# Should one code block's bar split Run / Ghostty / Copy, and which press leads?

**Answer.** Do not split it yet: with two actions a bar needs no menu, and the council put the split at **6.8/10**
(median of two seats) against today's two sibling buttons, which both seats would ship. Keep `Run in terminal` and
`Copy` as two buttons. When a third action arrives (`^gsty2v7x`, Open in Ghostty), split with **Copy leading** and the
chevron holding Run and Ghostty: one shared 1 px divider between the halves, a real chevron glyph in the label's colour
rather than the faint font `▾`, the same quiet fill as the other buttons (no filled green — it is the loudest thing in a
block, louder than the code), and a 44 px hit area on a phone at 390 px, where a 24 px chevron 3 px from a press that
executes code can run the command by mistake. The question this settles: what does one control in the bar offer, and how
is it split?

Owner's ask: `^ekhmzxqr` ("A Copy / Run split button for CLI commands"), item `^sbtn7k2m`.

## What today's bar is

`packages/web-plugin/src/markdown.ts:275-326`: the fence's language on the left; on the right the plugins' buttons
(`CodeBlockAction`, ranked) then **Copy**, both `buttonClasses.secondarySm` — same weight, one press each — in prose a
person selects across (`packages/design/src/preset.ts:405`). The bar is 3 px rows, 11 px mono label, 4 px radius
(design preset). Run in terminal is the only action a plugin adds today (`plugins/terminal/src/ui-metadata.ts:65-74`) and
it is `authority: 'human'`; Copy is the renderer's own (`markdown.ts:297`).

## References

| Reference | Kind | What it does | How I know |
| --- | --- | --- | --- |
| opencode, a code block in a session | leader | plugin `CodeBlockAction`s are sorted by a declared `order` and drawn as **separate buttons**, before the block's own affordance; no split | _read in source_ `~/.references/opencode/packages/app/src/runtime/plugin/render.tsx:241-292` |
| t3code, a code block in a thread | leader | copies a selection as Markdown by serialising the DOM and **skipping `button`, `input`, `script`, `svg` and `[aria-hidden]`**, so a block's buttons never pollute a copy; the buttons are siblings, not a menu | _read in source_ `~/.references/t3code/apps/web/src/markdown-clipboard.ts:5-16` |
| VS Code, fenced block in a Markdown preview | leader | no per-block toolbar at all: actions live in the editor's own menu and the Command Palette, and "Run Selected Text in Active Terminal" is a command, not a block control | _couldn't check_ a live screen this turn (no browser on this machine); from the editor's command list _(recall)_ — nothing built on it |
| GitHub, fenced block in a README or comment | other domain | one affordance, Copy, top-right of the block, revealed on hover; a block never runs anything | _couldn't check_ a live page this turn _(recall)_; no finding depends on it |
| WAI-ARIA APG, `menu-button` / split button | standard | a split keeps one tab stop per half, the main press repeats the last action, the chevron opens a menu whose first row is the main action | _couldn't check_ the APG page this turn; the rule our keys follow stays a TODO before code |
| our own renderer | ours | two siblings, Copy last, same weight; no menu anywhere in the bar | _read in source_ + the mocks below |

## The round

Two seats, two providers, six pictures (three pairs), `.tmp/copy-run-split/2026-12-26/`: `opus` (claude
`claude-opus-5-6`) **6.2**, `flash` (opencode `deepseek-v4.1-flash-free`) **7.4**, `node --run council:check` says
`round counts: visual, 2 seats`, **median 6.8**.

Pairs: p1 = A "Run leads, chevron holds Ghostty and Copy" against B today's two buttons (1280); p2 the same at 390; p3 =
A "Copy leads, chevron holds Run and Ghostty" against B "Run leads" (1280).

Both seats ship **today's two buttons** for pair 1 and 2, and both ship **Copy leading** when a split is unavoidable.
What they named: the split saves ~9 px, ~157 against ~166; a filled green lead is louder than the code and shouts when an
answer holds many blocks; a 3 px gap with square inner corners reads as a broken button rather than one control; the `▾`
is a 5 px font glyph that looks disabled; on a phone the chevron is 23 × 26 px, 3 px from a press that executes, so a
missed tap runs the command; Copy costs two taps. The weaker side should copy the other's visible Copy word and its
quiet fill.

My error in the round, for the record: side A was not one design in all three pairs (Run leads in p1/p2, Copy leads in
p3), which the Opus seat caught, so the median mixes two designs. The verdict above reads each pair, not the mixed median;
a clean second round (one A throughout, with the fixes below) is the next step, and it is what the item still owes.

## The three candidates as drawn

`splitbar-today-*`, `splitbar-run-leads-*`, `splitbar-copy-leads-*`, `splitbar-three-buttons-*` in the round folder, at
1280 and 390: mockups drawn to the preset's values (`bg-code`, `border`, 4 px radius, 11 px label, 24 px control) on the
fleet host `emi` — **not** screenshots of the app: no scene or capture of a code block's bar exists, and this study may
add no product or sandbox code.

## Verdict

1. Build nothing in the bar until Open in Ghostty exists: two actions do not earn a menu, and both seats would ship the
   present pair.
2. When Ghostty lands: `Copy ·▾` where the chevron holds `Run in terminal` and `Open in Ghostty`; halves joined by one
   shared 1 px divider, no gap; a chevron icon rather than the font glyph, in the label's colour; the same quiet fill for
   both halves; 44 px tall on a phone with the chevron's own hit area kept apart from the press that runs code.
3. Never a filled green lead in the bar.
4. Keys and words, before code: one tab stop per half, the main press repeating the last action, the chevron's menu
   opening on `ArrowDown`, its first row the main action (APG) — to be read in the APG page before the build.

## Skipped, and what nobody does

Skip: a hover-only Copy (GitHub) — a touch screen has no hover and the bar is always visible here. Skip: hiding a block's
actions in a menu with two items (opencode, t3code both keep siblings) — it costs a press and hides a word. Nobody
splits a two-action bar; of the two leaders I read in source (opencode, t3code), both keep the words visible — the
other two references are from memory, so two it is.

## Couldn't check

1. A live screen of VS Code, GitHub and the APG patterns: this machine has no browser, and the study forbids one there.
   Every finding above that rests on those is marked _(recall)_ and nothing was built on it.
2. Our own bar as a screenshot: no scene renders a code block, and the mockups are redraws.
3. The hard states the seats asked for: open menu, hover, focus, pressed, `Copied`, running, no terminal, a long language
   name, many blocks in one answer.
