## Seat: GPT 6.2 Sol (codex exec, -m gpt-6.2-sol, read-only, 8 images attached)

## Pair 1 — S1 vs REFERENCE A

- `S1` (#2) layout 7/10, density 6/10, type 6/10, states 7/10, polish 6/10. Overall #2 **6.4/10**, #1 **8.5/10**.
- Three gaps

  1. **List rows.** Lead with the question in 14 px semibold, then show asker and time in 12 px text. Aim for 60–64 px rows. [questions.ts:244](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui/questions.ts:244)
  2. **Group headers.** Keep Open expanded. Fold Answered and History into 32 px disclosure headers with counts. [questions.ts:537](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui/questions.ts:537)
  3. **Answered rows.** Show “Answer saved” as the row moves. Give the saved answer and its commit separate lines, like #1’s comment and file. [questions.ts:392](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui/questions.ts:392)

- Ship #1’s list structure.  
  Its folded resolved group and visible source metadata make unresolved items easy to find.

## Pair 2 — S2 vs REFERENCE B

- `S2` (#4) layout 7/10, density 6/10, type 6/10, states 6/10, polish 5/10. Overall #4 **6.0/10**, #3 **8.7/10**.
- Three gaps

  1. **Context rail.** When Questions is the sole alert, put “2 awaiting your answer” in the card header. [context-column-component.ts:660](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/apps/web/src/web/views/context-column-component.ts:660)
  2. **Card body.** Give previews 36–40 px rows with 13 px titles and 12 px metadata. Let the answered row grow to fit its preview. [context-column-component.ts:333](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/apps/web/src/web/views/context-column-component.ts:333)
  3. **Card footer.** Leave 8 px above the actions. Label the main action “View all 4 questions” and the chevron “Panel placement.” [context-column-component.ts:598](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/apps/web/src/web/views/context-column-component.ts:598)

- Ship #3’s card treatment.  
  Its title, details and actions each have a distinct place beside the conversation.

## S3 — expanded open row (no reference pair)

- **6/10** (#5).
- **Expanded header.** Add a chevron and subtle selected background so the owning row stays apparent. [questions.ts:420](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui/questions.ts:420)
- **Answer body.** Align the textarea with the question and cap it around 560 px. [questions.ts:248](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui/questions.ts:248)
- **Action footer.** Place “Open in thread” on the Answer/Skip line as a quiet navigation link. [questions.ts:500](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui/questions.ts:500)

## S4 — phone panel (no reference pair)

- **6/10** (#6). Text fits at 390 px. Filters wrap across three rows and their visible height is 32 px.
- **Filter buttons.** Give each a 44 × 44 px minimum target. [questions.ts:173](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui/questions.ts:173)
- **Search.** Give it a full row so the status choices stay together. [questions.ts:188](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui/questions.ts:188)
- **Direction filters.** Use one labeled menu so “You asked” stops wrapping alone. [questions.ts:587](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui/questions.ts:587)

## S5 — phone thread strip (no reference pair)

- **7/10** (#7). The full-width 44 px strip is easy to spot above the composer.
- **Strip copy.** Use “2 questions need your answer.” [ui-metadata.ts:38](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/plugins/agent-loop/src/ui-metadata.ts:38)
- **Trailing edge.** Add “Review” beside the up chevron to signal an action. [context-column-component.ts:783](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/apps/web/src/web/views/context-column-component.ts:783)
- **Strip border.** Keep amber on the indicator and quiet the full outline so the strip reads as a button. [context-column-component.ts:435](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/apps/web/src/web/views/context-column-component.ts:435)

## S6 — phone sheet (no reference pair)

- **6/10** (#8).
- **Sheet header.** For a Questions-only sheet, show “Questions” and the waiting count together. Repeating the amber banner pushes the first row down. [context-column-component.ts:800](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/apps/web/src/web/views/context-column-component.ts:800)
- **Answered row.** Wrap the reply preview and give the clipped commit its own line. [context-column-component.ts:502](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/apps/web/src/web/views/context-column-component.ts:502)
- **Sheet footer.** Use one 44 px “View all questions” button. Put docking choices in the panel menu. [context-column-component.ts:613](/Users/astahmer/dev/maocode-threads/agent-web-ux-r111-questions2/apps/web/src/web/views/context-column-component.ts:613)

## Confusing

- “All” and “Both” look like competing selections.
- “Skip” could mean defer or close.
- “1 answered of 4” counts four questions, but only three rows are visible in #4 and #8.
- “No: keep it one more release.” reads like a yes to “Keep the old API for one release?”
