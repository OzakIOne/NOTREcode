# The thread replay on a phone (r46, 2026-12-06)

The owner on the r43 phone replay: "the replay on phone UX really sucks, wth is this layout": a floating card of a
full-width Skip idle, bare zoom boxes and three stacked selects over the thread, under a transport row of bordered
words. This round copies how mobile video players and settings sheets solve the same need: control playback on a small
screen while keeping the content in view, with the rarely used settings one tap away.

## References

| Element             | Who does it best                                                                                                                                                                           | What notrecode did (r43)        | Verdict                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- | -------------------------------------------------------------------------------- |
| Transport           | YouTube mobile and the iOS player: bare icons (previous, play/pause, next), the time as text (`0:48 / 6:44`)                                                                               | bordered words `‹ Play ›`       | copy: icon buttons, 44 px targets, `12:04 · 3/18` (clock and step)               |
| Settings entry      | YouTube's gear                                                                                                                                                                             | a gear-in-a-box                 | copy: a bare gear                                                                |
| Settings surface    | YouTube's bottom sheet: docked to the screen bottom, full width, drag handle, swipe down to close ([9to5Google, 2024](https://9to5google.com/2024/11/07/youtube-playback-speed-redesign/)) | a card floating over the thread | copy: the kit `Drawer`, swipe down, backdrop                                     |
| Speed               | YouTube's 2024 sheet: a row of preset buttons                                                                                                                                              | a native-looking select         | copy as a segmented control (0.5× 1× 2× 4×)                                      |
| A boolean setting   | iOS Settings: name at the start, a switch at the end _(recall)_                                                                                                                            | a toggle button                 | copy with the kit's settings switch                                              |
| A choice among many | YouTube's old speed list with a check on the current one; iOS Settings' value row with a chevron that pushes the list _(recall)_; Linear mobile's filter rows _(recall)_                   | stacked selects                 | copy: Who and File are value rows; a tap pushes a checked list, a pick pops back |
| Back to live        | —                                                                                                                                                                                          | a big bordered button           | a quiet accent word, Live, at the row's end                                      |

Desktop keeps its inline row: there the controls fit and the popover never opened.

Contact sheet (390 px; main, r43, after, the two YouTube references): `apps/web/artifacts/r46-replay-phone/contact-390.png`.

## Left out

1. A slider for speed with − and + (YouTube 2024): four presets cover a replay; a slider adds a control for nothing.
2. Play turning into Replay at the end: the end state disables Play, which reads as done; deferred with the dock gaps
   in `plans/31-deferred.md`.
