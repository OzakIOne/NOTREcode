---
work: plan
id: dnm4k7q2
workstream: rcjhw814
short: Drafts
audience: internal
---

# Words in a draft become real references while you type

The owner pointed at a video (asks `^p8ysdm5p`, `^5dksnwb2`, `^qyvz0bkh`, 2026-12-27): "make the side panel have 24px
padding" marks "side panel", a drawer joined to the message box asks "Are you talking about the Right panel?" with its
picture, and Yes turns the words into a reference. It replaces the direction of "Read your draft" (ask00068, unlanded on
`keep/read-your-draft-reading-model`): words are grounded before sending, not commented on by a model.

`DECIDED` (owner, 2026-12-27, visual review `125be76d`): Good on all six pictures of the prototype; build it as shown.

- [x] A clickable prototype on invented data, desktop, phone and dark ^dnpr27kq
- [x] Proof that an app's parts and values can be indexed: works for a React dev server with nothing changed in the app, and for our own UI; a production build loses files and most names; other frameworks unknown ^dnpx27kq
- [x] The matcher and its precision sets as a test, no UI ^dnmt27kq
- [x] Files and threads with the drawer and the setting. Fleet unit `92455961bb6fcc1e`, desktop and phone `4bc12fecc51f9691` ^dnft27kq
- [x] Repair review findings for ask `p8ysdm5p` on top of `45407066892e`. Fleet red `d1ccad302f4f859e`, unit `1ce7104eab9f768e`, desktop and phone `742fa8a0d6fec50c` ^dnrv27kq
- [x] Repairs of the second review: a reference replaces the whole of `./src/retry.ts` and finds `.gitignore`, a press may ask about a third name, and Escape after a press gives the button back (ask `p8ysdm5p`). Fleet red `fbc358712504acf7`, `cda1185283ad0ad9`, `01957cb460e2566e`, desktop and phone green `1d583794f7eff1c3` ^dnrw27kq

- [x] Recognise files in the chosen project and machine before the first send (ask `p8ysdm5p`). Fleet browser `b807a880c9b9b525` and unit `4e72ec7fe4557e78` cover project switching, access refusal and machine routing. ^dnprj27q

The composer waits for preferences. A new draft reads file names from the selected project on its chosen machine. With no folder or an unavailable machine it can still name recent threads. The shared-word regression checks reuse of the ranked results across edits with 25 titles, without a timing claim.

- [ ] Parts by name and file, read from the source of a React project or ours ^dnps27kq
- [ ] A part's picture, padding and scale from the app's dev page, when it is open in a browser we control ^dnpv27kq

The three asks stay open until parts and values work.

## Fixed rules

1. Typing makes no request and calls no model. A test holds it.
2. Enter always sends, the caret stays in the text, and Escape silences the phrase.
3. At most two questions per message that NOTREcode asks by itself; a press may ask about every name. Words nobody confirmed go out as plain words.
4. One setting with three values: ask by itself (default), only when I press, off. Off loads no list.
5. The drawer and the matcher load only when the message box is used. Budgets are not raised.
6. The time per letter is measured in a phone-sized browser on the fleet with 200 threads and 20,000 files.
7. When a picture is missing because no dev page is open, the drawer says so in plain words.

## What the matcher does today

`plugins/threads/src/ui/draft-names.ts`, with the file and thread drawer in `draft-drawer.ts`. The test sets are invented by two models, so they show the rules
hold, not how the owner writes.

| | Result |
| --- | --- |
| 200 drafts that name something | 184 right, 1 wrong, 44 missed (a draft can name several) |
| 598 ordinary drafts | 3 marked: "date range", "search bar", "date picker" |
| The same 598 with this repository's 18,757 files | 4 marked |
| One letter, phone-sized browser slowed four times, 200 threads, 20,000 files | 0.4 ms in the middle, 1.2 ms at p95; the first letter 29 ms |

Numbers and command: [verification/bench/draft-names](../../verification/bench/draft-names/README.md).

## What the proof found

| | React app (shadcn-admin, Vite, React 19) | Our web UI |
| --- | --- | --- |
| Own parts with a usable name | 141 of 159 | all of about 73 |
| Right file, 10 random parts by hand | 10 of 10 | 10 of 10 |
| Padding matched to a step of the app's scale | 228 of 236 | 42 of 49 |
| First index of a page | 0.65 to 0.9 s | 0.19 s |

A page knows only what is open, so names and files come from the source and the page adds picture and values. Reuse:
`page.pick` and the source stamps of our Vite plugin; `bippy` (MIT) reads React's own debug data.
