# Visual council: Settings save target (portability S4), 2026-12-07

Blind pairs: a = VS Code Settings (User / Workspace) and Profiles, b = maocode Settings › General. Prompt: `prompt.txt` below. Seats: GPT 6.2 Sol (codex, images attached), Claude Opus 5.5 (claude -p, Read tool). DeepSeek Flash was not asked: its seat script sends text only and cannot see the captures.

```text
Answer from knowledge only; do not run commands or edit files. Look at the four images: a-1280.png and b-1280.png are two settings screens at desktop width, a-390.png and b-390.png the same two at phone width (a-390 is a desktop screenshot scaled down). The need both address: a settings page where every change autosaves, and the person must see WHERE a change will be saved (which profile or layer) before they change anything, and which layer each value comes from.
For each side (a, b) score /10 on: layout, density, type, states, polish, and specifically how clearly it shows the save target and each value's origin. Then: name what the weaker side should copy from the other, and say which side you would ship. Keep it under 250 words. End with one line: "SCORES a=<n> b=<n>" (overall /10).
```

## Round 1

### Sol

OUGABOUGA

## SHOWCASE

1. **A** — Layout 7/10, density 8/10, type 7/10, states 6/10, polish 7/10, save target 8/10, value origin 4/10. The compact desktop layout makes the active **User** or **Workspace** scope easy to spot before editing. The scaled phone image is hard to read. “Modified in User” flags a change in another layer. The source of the displayed “off” stays unclear.
2. **B** — Layout 8/10, density 6/10, type 8/10, states 8/10, polish 8/10, save target 8/10, value origin 8/10. Clear type and roomy phone controls. About pushes the first setting down. “Saving to alex” names the destination up front. “Set in installation · default tab” identifies the shown value’s source and default, and Reset sits beside the control.
3. **Ship B.** A should copy B’s explicit save-target label and put the source layer and default beside each editable value.
4. ⚠ Autosave feedback is unverified from the stills.

SCORES a=7 b=8

### Opus

OUGABOUGA

**SHOWCASE**

**A: VS Code, User/Workspace tabs**

1. Layout 8: the save target is a tab at the top, so you pick it before you see any value.
2. Density 8: tight rows and a tree nav, nothing wasted.
3. Type 7: clear hierarchy, but the section titles are oversized.
4. States 7: a left bar marks a modified value, and "(Modified in User)" links to the other layer.
5. Polish 8: consistent and calm.
6. Target and origin 9: the target is always visible, and the origin is inline next to the setting name and clickable.
7. ⚠ No real phone layout: a-390 is a desktop screenshot scaled down.

**B: maocode, "Saving to alex"**

1. Layout 6: "Saving to" sits below search, after a divider, and About comes between it and the settings, so the target feels detached.
2. Density 6: About, the description line and the large gaps push the settings down.
3. Type 7: clean, but the origin line is small and grey.
4. States 6: the modified bar and Reset work, but nothing says that a write to alex will override the "installation" value.
5. Polish 7: real phone layout, good touch targets and a tidy segmented control.
6. Target and origin 5: "alex ▾" doesn't say what kind of layer it is (profile? user?), and "Set in installation" is easy to miss.

**What B should copy from A**

1. A scope bar (Installation | Profile: alex | Project) as tabs next to the "General" title, not a dropdown below search.
2. The origin inline after the setting name, e.g. "(Set in Installation)", as a clickable link.
3. Move About out of the settings flow.

**What A does better than B anyway:** nothing to copy back except a real phone layout and the per-row Reset.

**Ship:** A's pattern, built into B's phone-ready shell. Of the two as they stand, A.

SCORES a=8 b=6

## Round 2

### Sol

OUGABOUGA

## SHOWCASE

| Score /10    | A                                                                                                     | B                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Layout       | **6** · Clear desktop split. Scaled desktop layout is cramped on phone.                               | **8** · Desktop sidebar and a focused phone view with Back.                          |
| Density      | **7** · Compact desktop rows.                                                                         | **7** · Comfortable controls. About pushes settings down.                            |
| Type         | **6** · Clear desktop hierarchy, tiny phone text.                                                     | **8** · Readable hierarchy at both widths.                                           |
| States       | **7** · Selected scope, modified marker, sync timestamp.                                              | **8** · Selected value, Modified filter, Reset.                                      |
| Polish       | **7** · Consistent desktop styling.                                                                   | **8** · Cohesive controls sized for touch.                                           |
| Save target  | **8** · User and Workspace tabs are prominent above the fields.                                       | **7** · “Saving to alex profile” is explicit but sits below About.                   |
| Value origin | **4** · “Modified in User” flags another layer. The source of Workspace’s displayed “off” is unclear. | **9** · “Set in installation · default tab” identifies the source layer and default. |

A should copy B’s explicit “Saving to” label, per-setting source line, and phone layout. **Ship B**, with the save-target picker pinned directly below search so the destination stays visible during edits.

⚠ Autosave feedback is unverified from the screenshots.

SCORES a=6 b=8

### Opus

OUGABOUGA. Two screen judged.

**SHOWCASE**

**A (VS Code style)**

1. Layout 8: User and Workspace tabs sit above everything. Clean sidebar and content split.
2. Density 8: tight, little waste.
3. Type 7: small grey category prefix ("Files:"), clear title, quiet description.
4. States 7: left bar marks modified value. "(Modified in User)" shows when another layer is set.
5. Polish 8: mature and consistent.
6. Save target 8, origin 6:
   1. The tab shows the save target before any edit.
   2. Origin shows only when a value is set in another scope, not on every row.
   3. Profiles live on a separate screen, so the active profile is not visible here.
7. Phone 2: no phone layout. Scaled desktop, text unreadable.

**B (maocode)**

1. Layout 7: real phone layout with a working Back button. The About block pushes the save target down.
2. Density 6: long descriptions and much space between blocks.
3. Type 8: good heading scale, easy to read.
4. States 7: Reset button, Modified filter, accent bar on the focused row.
5. Polish 7: low contrast on grey captions, and the "alex profile" select is small.
6. Save target 6, origin 8:
   1. "Saving to" exists, but it sits under About, halfway down on phone, and scrolls away.
   2. Every row says its origin ("Set in installation · default tab"). This beats A.
7. Phone 8: 44 px targets, nothing overflows.

**B copy from A**

1. Put "Saving to" at the top, next to Search, and keep it sticky. Make it the first thing seen.
2. Move About to the end of the page or into its own section.
3. Write origin as A does ("Modified in alex profile"), with the layer name as a link.

**Ship:** B, after those three fixes. A fails on phone and hides the profile.

SCORES a=6 b=7

## Round 3

### Sol

OUGABOUGA

**SHOWCASE**

1. **A** `/10` · Layout **6** · Density **8** · Type **6** · States **7** · Polish **6** · Save target **7** · Value origin **5**. The desktop layout is compact, with User and Workspace tabs above the controls. The active tab implies where edits go. “Modified in User” flags an override in another scope, while the origin of the displayed Workspace value, `off`, stays unclear. The scaled phone reference is hard to read.
2. **B** `/10` · Layout **8** · Density **7** · Type **8** · States **8** · Polish **8** · Save target **9** · Value origin **7**. “Saving to alex profile” appears before the controls at both widths. The first row shows the installation source, default, selected value, and Reset. The Queue row has no visible source. The desktop modal uses more space, and the phone layout keeps controls readable and easy to tap.
3. **Copy and ship.** A should copy B’s explicit save target, per-setting source line, and single-column phone layout. I’d ship **B** once every row names its source, including inherited and default values.

SCORES a=6 b=8

### Opus

OUGABOUGA

**SHOWCASE**

**A: VS Code, User/Workspace tabs**

1. Layout 8: tabs, tree and content are the familiar three-part split.
2. Density 8: tight rows with short descriptions.
3. Type 8: clear hierarchy, with the label's category part in normal weight and the name in bold.
4. States 6: shows a modified bar and "Modified in User", but no reset next to the value and no autosave signal.
5. Polish 7: dark theme is consistent. The 390 shot is the desktop scaled down, so there is no real phone layout (⚠ at most 4 on phone).
6. Save target and origin 7: the scope tab is always on top and hard to miss. Origin only shows when another layer overrides the value, so a value at its default says nothing.

**B: maocode, "Saving to" picker**

1. Layout 7: a dialog with nav and content works, and the phone layout is real, with back navigation.
2. Density 6: descriptions run long and "Every open page follows a change" repeats on each setting.
3. Type 7: clean and quiet, but the origin line is too faint.
4. States 7: modified bar, Reset next to the value, and a Modified filter.
5. Polish 7: small radii and touch targets that fit a phone.
6. Save target and origin 8: "Saving to alex profile" names the layer before any edit, and each value says where it comes from ("Set in installation · default tab"). Two gaps: the picker sits small below the search and scrolls away, and "Enter while a turn runs" shows no origin.

**What B should copy from A**

1. Make the save target as prominent as A's scope tabs: a segmented row or a sticky header that stays visible on scroll.
2. Use shorter descriptions.

**Ship:** B. It answers both "where will this save" and "where does this value come from" for every value, and it works on a phone.

**FEEDBACK NEEDED**

1. Should every setting show its origin, including ones at their default ("Default")? Right now a missing line reads as "unknown".

SCORES a=7 b=7.5

## Round 4

### Sol

OUGABOUGA

**SHOWCASE**

| /10                  |   a |   b |
| -------------------- | --: | --: |
| Layout               |   6 |   9 |
| Density              |   8 |   7 |
| Type                 |   6 |   9 |
| States               |   6 |   8 |
| Polish               |   7 |   8 |
| Save target clarity  |   6 |   9 |
| Value origin clarity |   4 |   7 |

1. **a.** Compact desktop layout. User and Workspace tabs imply where edits go. “Modified in User” flags an edit at another scope, leaving the source of the displayed `off` value implicit. The scaled phone image is hard to read.
2. **b.** Readable phone layout with room to tap. “Saving to alex profile” names the destination before any edit. “Set in installation · default tab” shows the current source and the default. The Queue row leaves its source implicit.
3. **Copy and ship.** A should copy B’s named save selector above the controls, inline source labels, and phone layout. I’d ship **B** with a source label on every row and one consistent name for the machine layer.

SCORES a=6 b=8

### Opus

OUGABOUGA

**SHOWCASE**

**A (VS Code)**

1. Layout 8: User/Workspace tabs sit above the tree. Mature two-pane layout.
2. Density 8: tight rows. Descriptions stay short.
3. Type 8: "Files: **Auto Save**" puts category then name in a clear order.
4. States 7: the modified bar and "(Modified in User)" show where a value changed. Default values show no origin.
5. Polish 8.
6. Save target and origin 7: the scope tab is the save target, but plain tabs don't read as "where my change goes". You only see where a value comes from when another layer sets it.
7. Phone ⚠: a-390 is only a scaled-down desktop screenshot, so there is no phone layout to judge.

**B (maocode)**

1. Layout 7: a modal on top of the app leaves unused space at 1280. The phone layout is real and works: Back, stacked controls, big touch targets.
2. Density 6: long descriptions and lots of padding. "Enter while a turn runs" has 4 lines of description.
3. Type 7: clear headings, but the origin line is small and grey.
4. States 7: modified bar, Reset, origin line. The unmodified row ("Enter while…") shows no origin.
5. Polish 7: the "maocode" chip is noise.
6. Save target and origin 8: "Saving to [alex profile | This machine]" is explicit and comes before any control. Weak points: the origin says "installation", which is not one of the save choices, so the words don't match. The bar probably scrolls away.

**What B should copy from A**

1. Put the target in the header strip so it stays visible while scrolling.
2. Shorter descriptions.
3. One set of layer names, shared by the save target and the origin line.
4. Show origin on every row, including "default".

**What A should copy from B**

1. Label the tabs "Saving to".
2. A real phone layout.

**Ship:** B, after fixes 1 and 3. It solves the actual need better.

SCORES a=7.5 b=7

## Plugins page (2026-12-07, after S4), one round

Blind: a = VS Code Profiles, b = ours (Plugins with the own profile, phone, New profile). Seats: Sol, Opus, DeepSeek Flash (briefs/flash-seat.sh --image).

### psol

OUGABOUGA

**SHOWCASE**

| Criterion    | a /10                                                                              | b /10                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Layout       | **8** · Profiles and details sit side by side.                                     | **7** · Phone Back navigation works visually. The desktop overlay squeezes the list.                               |
| Density      | **8** · Compact, scannable profile and contents rows.                              | **5** · Two searches and stacked filters push plugin rows down.                                                    |
| Type         | **7** · Strong title, faint secondary labels.                                      | **8** · Clear hierarchy and readable control labels on both screens.                                               |
| States       | **8** · Selection, “In use,” and the new-window default have distinct cues.        | **7** · “Create and use” and “Cancel” are clear. The draft name crowds the current destination.                    |
| Polish       | **8** · Consistent alignment and quiet chrome.                                     | **7** · Consistent controls. The phone filter strip clips mid-label.                                               |
| Save target  | **5** · “In use” identifies the active profile. The write destination is implicit. | **9** · “Saving to” names the selected profile or machine before the editable controls.                            |
| Value origin | **2** · Contents lists resource categories. Individual origins are opaque.         | **5** · The Overlay setting names its source and default. Plugin rows and Queue/Steer leave their source implicit. |

**a should copy** b’s explicit “Saving to” selector and the source and default shown beside the Overlay setting.

**I’d ship b**, with the save target kept visible on scroll and the effective layer named beside every editable value. Those two cues carry the most weight for autosave.

SCORES a=6 b=7

### popus

OUGABOUGA

**SHOWCASE**

**a: VS Code Profiles**

1. Layout 8: a clean master/detail split with the profile list on the left and its contents on the right.
2. Density 7: calm and spacious, though a lot of the right pane is empty.
3. Type 8: the hierarchy is clear (title, then section, then rows).
4. States 6: it shows which profile is in use (✓ In use), but it has no empty, created or error states.
5. Polish 8.
6. Save target and value origin 4: you can see the active profile, but nothing on the settings themselves says where a change will land or which layer a value comes from.

**b: ours**

1. Layout 6: "Saving to" sits under the search box and a divider, so it reads like a filter. Plugins has 4 stacked rows of filters and chips before the first plugin.
2. Density 5: too much filtering at the top. On the 390 px phone the category chip row is cut off at the right edge.
3. Type 7: good headings. The lowercase "alex profile" next to "This machine" looks uneven.
4. States 7: the New profile form works inline (name field, Create and use, Cancel). It leaves "This machine" next to the name field, and the buttons wrap onto their own line.
5. Polish 6.
6. Save target and value origin 8: the target is shown before any change, and each changed setting shows its origin ("Set in installation · default tab") with an accent bar and Reset. Plugin rows don't say which layer turned them on.

**What each side should copy**

1. b from a: move the target into the page header as one control with a ✓ In use mark on the active profile. Fold the filter rows into a single filter menu. Show which layer turned each plugin on, like a settings row does.
2. a from b: show each value's origin on the row and offer Reset.

**Ship: b.** It is the only one that meets the need of showing where a change saves and where each value comes from. It needs the header and filter cleanup first.

SCORES a=6 b=7

### pflash

a — layout 8, density 7, type 8, states 8, polish 8; save-target 7, origin 3.  
b — layout 7, density 6, type 8, states 8, polish 7; save-target 9, origin 4.

a’s profile sidebar, selected/in-use state, and content grouping are calmer. b’s “Saving to: alex profile / This machine” is the strongest pre-change target cue, and pc’s inline “This machine → work0 / Create and use” handles the no-profile case well; phone keeps it visible. Neither shows per-value origin (local vs inherited/profile vs machine). b is denser with chip counts and two search fields, but target clarity matters more.

Weaker a should copy b’s persistent save-target control, inline new-profile creation, and explicit autosave assurance. b should copy a’s simpler sidebar/selected-profile context and tighter category grouping; add origin badges per value. Ship b, after adding origin indicators; a feels cleaner but doesn’t satisfy the core target cue as directly.

SCORES a=7 b=8
