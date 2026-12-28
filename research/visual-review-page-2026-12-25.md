# How should a person compare before and after pictures and answer?

Replicate Argos: one change fills the window, a list beside it says what is still to look at, what differs is marked on the
picture, and accepting goes on to the next one. Before and after swap in place, as in Chromatic.
Departures:

1. An answer is saved as it is given and nothing is sent until the person sends the whole review: here an agent waits for all of it.
2. Outlines around the changed places instead of coloured pixels, and only when both pictures have one size.
3. Closing the window is "later": the review stays open with its answers, its pictures kept.

Owner, 2026-12-24: "i need to see it; open a html file showing before after etc again; btw lets make this a default pattern
i think its easier to review no?"

## References

1. **Chromatic** (leader; [diff inspector](https://www.chromatic.com/docs/diff-inspector/), _documented_): one or two
   pictures up; `1` swaps baseline and latest in place, `3` toggles the difference, `a` accepts, `d` denies; a comment box
   under each change.
2. **Percy** (leader; [Visual Reviews 2.0](https://www.browserstack.com/blog/introducing-visual-reviews-2-0/), _documented_,
   several years old): side by side or overlaid; `←` and `→` show the original and the new one, `A` approves, "Request changes".
3. **GitHub, image comparison** (leader; [docs](https://docs.github.com/en/repositories/working-with-files/using-files/working-with-non-code-files),
   _documented_): 2-up, swipe and onion skin; 2-up shows a change of size, onion skin a small move.
4. **Argos** (open source; [review](https://argos-ci.com/review), _documented_): `Y` and `N` decide.

## Findings

| Finding                             | Who                      | How known  | Constraint                                     | notrecode today               | Verdict                                                                        |
| ----------------------------------- | ------------------------ | ---------- | ---------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------ |
| Old and new swap in place           | Chromatic, Percy         | documented | both at one scale, or everything seems to move | two pictures under each other | Copy: a switch, a press on the picture, `←` and `→`                            |
| Side by side shows a change of size | GitHub, Chromatic, Percy | documented | needs two readable widths                      | none                          | Adapt: a third view from 1000 px of width, and the first one for tall pictures |
| The decision sits with the picture  | Chromatic, Percy, Argos  | documented | must stay in sight at 390 px                   | choices far from the picture  | Copy: the answers are under the page, also full screen                         |
| A refusal says what to change       | Chromatic, Percy         | documented | an agent has to act on it                      | an optional note              | Copy: "Change this" opens a field for words, which may stay empty              |
| One key accepts                     | Chromatic, Percy, Argos  | documented | a wrong key must be reversible                 | none                          | Copy: `G`, `C`, `N`; an answer can change until the review is sent             |
| Swipe slider and onion skin         | GitHub                   | documented | small targets on a phone                       | none                          | Skip: the swap in place shows the same                                         |

## Visual council

Round 1 (2026-12-25), against Chromatic's review screen; both seats saw the pictures, ours as "product A". **Median 6**
(Claude Opus 5.5: 5.5; GPT-6.2 Sol: 6.5), under the bar of 8. Both would ship ours for this task, because the answers sit
next to the pictures. The two DeepSeek seats did not run: their monthly allowance was spent.

1. Changed after round 1, scored in round 2: the page takes its whole height, so one thing scrolls and nothing is cut off in
   a box of its own; the full screen button sits in the row of the answers; on a phone the answers fill the width; a
   picture drawn smaller than it is has "Real size"; "Before", "After" and "New" read at a glance.
2. Left, on purpose: no overlay that colours the differences (below); "Good" is off while words are typed, so they are
   never dropped; the page falls back to the system font, because it may load nothing.
3. Left, outside this screen: the Questions header takes much of a phone, and the round new-thread button covers a corner.

Round 2 (2026-12-25), the improved version, the last round the orchestrator allowed. **Median 6.75** (Claude Opus 5.5: 6.5;
GPT-6.2 Sol: 7), still under 8, so the page does not land until the owner has seen it. Both would again ship ours. Open:

1. Pictures side by side in the panel, and on a phone, are too small to read without "Real size" or full screen.
2. The round new-thread button covers part of a picture on a phone (it belongs to the app, not to this page).
3. The second change is cut off above the answer field until one scrolls.
4. One seat again asks for a mark on what differs (left out on purpose, see above).

Changed after round 2, **not scored** (the orchestrator, 2026-12-25; the owner judges it): side by side is offered in full
screen only, and closing it goes back to one large picture. The pictures the seats saw had it left on in the panel, which
the browser test did, not a person. Every picture opens whole; where it is drawn smaller than it is, a press shows its real size around the
pressed place and the next press goes back, as in a photo app, with the cut sides faded like a long line of code. (Opening
in real size was tried first: on a phone it hid the very thing under review.) The list ends with room for the round
button, and the titles count the changes ("1 of 2").

### Redesign after round 2 (2026-12-25)

The owner, 2026-12-25: "Improve it to 8 first." What cost points in rounds 1 and 2, by cause, and what answers it now:

| Cause                                              | Now                                                                                              | From              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------- |
| Nothing marks what differs, pictures too small     | outlines; one change at a time over the whole window; on a phone the difference at its real size | Argos, Chromatic  |
| All changes in one scroll, one answer for them all | a list with a state per change, an answer per change, saved at once; "Good" goes to the next     | Argos             |
| The phone's header and round button cover pictures | the window covers the app; the answers sit in one bar at the bottom                              | Argos             |
| "Good" is grey without a reason                    | nothing is grey: "Good" and "Change this" save at once, Send goes to the first change left       | no reference seen |

The stored HTML page of the first version is gone: the app draws the pictures. Before and after HTML pages that agents make
stay as they are (orchestrator, 2026-12-25).

### Rounds 3 and 4, against Argos (2026-12-25)

Two seats each, Claude Opus 5.5 and GPT-6.2 Sol. All four answers would ship ours for this task.

| Round | Opus 5.5 | GPT-6.2 Sol | **Median** | Argos (Opus, Sol) |
| ----- | -------- | ----------- | ---------- | ----------------- |
| 3     | 7.4      | 8.1         | **7.75**   | 6.1, 6.5          |
| 4     | 7        | 8           | **7.5**    | 5.5, 6.5          |

Changed after round 3, scored in round 4: "5 of 14 answered" with a bar, also in the phone's header; "Next unanswered" (`N`); tall
pictures open side by side on a desktop; stronger titles; one look for the tools and boxed key hints.

Round 4 was the last one allowed and stays under 8. What it named, in the order of what it cost:

1. The chosen view ("After") and a switched-on tool ("Outlines", "Zoom") have the same grey fill, so they read as one group.
2. After "Done" the typed words are not shown in the list, and nothing says they are saved.
3. The list's thumbnails are too small to read.
4. On a phone the whole wide picture is too small to read (the change at its real size is under it), and the arrows are small.
5. When everything is answered, the blue ring on "Good" and the blue "Send review" compete.

Points 1, 2 and 5 were changed after round 4 and **not scored again** (the orchestrator, 2026-12-25): a tool that is on has a
ticked box and only the chosen view is filled; the list shows the typed words under "Change this"; a given answer has its
colour from the list, so "Send review" is the only blue button. Points 3 and 4 stay as known limits. The owner decides
whether it lands.

## Reviews and questions as one design (2026-12-27)

The owner had ten waiting reviews in one thread, each a row with its own button, and choices whose pictures were cut. Compared from
memory, not re-checked signed in: GitHub's pull request review ("Request changes" needs words, files are done one after the
other with a count), Linear's inbox and Superhuman (the next item opens by itself), Figma's prototype view (one thing large, one
action). Two seats (Opus 5.6, Haiku 5.5) scored drawings of each step.

| Question                | Kept                                                                                       | Not kept, and why                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Where a refusal lives   | In the strip that holds the review's comment; words are required (the orchestrator's pick) | A menu under "Send review": it hides "no" and covers the picture                   |
| Several waiting reviews | One line with the number, then a tab in the order they were asked                          | A row and a button for each                                                        |
| A question's large view | The review's window, the choices beside one large picture                                  | A second viewer                                                                    |
| Pictures on the card    | Whole, at the card's size; a press opens the gallery                                       | Cut at the frame: the orchestrator allowed the change, the first brief had kept it |
| Small pictures          | Real size, said on the page and to the agent                                               | Enlarging them                                                                     |

Opus gave the drawings 6 to 8 of 10 and Haiku 5 to 7, both lowest for the cut pictures on the card (4 and 5), which this change repairs.
The built screens were not scored.

## Skip

1. Colouring every changed pixel: text that moves by one pixel lights up whole pages. The outlines say so instead ("most of it").
2. Comments pinned on a picture: the orchestrator put them later (2026-12-24).

## Couldn't check

1. The products themselves: everything above is from their documentation, none was used signed in.
2. Percy's own page about its review screen answers 404.

## What none of them do

None of them says what happens to a picture nobody looked at. Here a review keeps its pictures until a person answers.
