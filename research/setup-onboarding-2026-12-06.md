# The `notre setup` web flow against Raycast and Linear onboarding (2026-12-06)

Owner round 34, item 12: the first run as a real full-page flow, one step per screen, with progress, skip, keyboard and
back, covering welcome, accounts, first project, recommended plugins, theme and first thread, on the same steps
`notre setup` walks (`onboarding.status`).

## References

### Linear

Sources: [Supademo teardown](https://supademo.com/user-flow-examples/linear),
[Growth Dives walkthrough](https://www.growthdives.com/p/the-onboarding-linear-built-without) (screenshots of each screen).

1. Anatomy: a chrome-less full window, one centred column (about 480–560 px), a large title, one short line under it,
   the screen's one control, one primary button. No sidebar, no app behind it.
2. Order after sign-up: welcome → light or dark (asked first, "the first moment the product is configured for the
   user") → the command menu taught with big keyboard-key visuals → join team → GitHub explainer → invite → done.
3. Optional screens (GitHub, invites) are skippable and never block the path to the workspace.
4. The theme screen is two large preview cards; picking one repaints the whole flow at once.
5. It ends by dropping you into the product with a task checklist; there is no celebration screen.

### Raycast

Sources: [first-run walkthrough](https://mvolkmann.github.io/blog/raycast/?v=1.1.1),
[Raycast manual quickstart](https://manual.raycast.com/quickstart).

1. Anatomy: a welcome screen with one "Begin setup" button; each following screen is one decision with Continue.
2. The extensions screen is a list of rows, each with an icon, a name, one line and a toggle; the recommended ones
   are on, and the list scrolls inside the window.
3. Then the hotkey screen (the one shortcut that reaches everything), an optional email, and "Launch Raycast".
4. Enter continues; every screen is keyboard-only.

## What we copy

| Element                 | Best at | notrecode before                                         | Verdict                                                                 |
| ----------------------- | ------- | -------------------------------------------------------- | ----------------------------------------------------------------------- |
| Full-page, chrome-less  | Linear  | a card on the empty thread page; a 2014-style bridge app | copy: `?setup` boots a page of its own, no rail, no dock                |
| Welcome with one button | Raycast | none                                                     | copy: "Get started", Enter                                              |
| Theme early, big cards  | Linear  | Settings › Appearance only                               | copy: second screen, System / Light / Dark cards, repaints at once      |
| One decision per screen | both    | the card's "one at a time" layout                        | copy: each screen is one `onboarding.status` step or one group of them  |
| Toggle list for add-ons | Raycast | checkbox rows in the card                                | copy: the recommended plugins as rows with a switch each                |
| Teach the one shortcut  | both    | a footnote on the card                                   | adapt: the last screen shows ⌘K as keys                                 |
| Progress                | Linear  | "Step 3 of 7"                                            | adapt: a segmented bar (each segment jumps to its screen) and the count |
| Skip and Back           | both    | Skip per step                                            | copy: Back, Skip this step, Skip setup                                  |
| Celebration screen      | Raycast | none                                                     | adapt: a short "You're set" summary of each step, then the thread opens |
| Email capture, invites  | both    | none                                                     | skip: no account system to invite into                                  |

## What none of them do that notrecode needs

1. Every screen is an operation's step: the CLI (`notre setup`), the TUI `/setup` and this page walk the same
   `onboarding.status` report and run the same actions, so a step done on one is done on all.
2. The first project: a folder on the machine that runs notrecode (pick or clone, then trust), which a hosted product
   never asks.
3. It must be reachable again later (Settings › Setup), and a step already done shows as done instead of asking again.
