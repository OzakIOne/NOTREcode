# @notrecode/projects

One bounded read of a project's work for the Projects page: `projects.summary` answers one part for up to 50 projects
at once so a list paints each part as it arrives and one project never holds up the others.

## What it provides

| Operation          | Kind  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects.summary` | query | One part (`threads`, `reviews`, `pullRequests` or `history`) for each of up to 50 project paths, answered in the order given. `Threads` counts working, waiting and failed threads and lists up to three that need attention with their titles; `Reviews` counts the project's pending reviews, names the newest and says when the read filled its page (`capped`); `PullRequests` counts open pull requests and failing checks, carries the newest three and says when the read filled its page (`capped`); `History` gives the last revision and when the repository last fetched. An unavailable source answers `Unknown` with `off`, `denied`, `failed`, `noToken`, `notRepository` or `noRemote`, a message and the next step, never a zero. |

The operation is exposed to `@admin` alone (`notre projects summary` on the CLI, an MCP and agent tool, and a palette
action) because its rows name projects and reveal repositories. It invokes the sources as the caller: a source whose
plugin is off or whose read the caller's grant does not include stays `Unknown` instead of answering from the plugin's
own authority. Threads are read with bounded concurrency (4 at a time); a failed project is that project's `Unknown`
with the source's hint and the rest of the rows still answer.

The project list's pure order, `needsYouFirst(projects, parts)`, sorts waiting reviews first, then failed or waiting
threads, then failing pull requests, then working threads, and falls back to the rail's own placement (`byPlacement`).

## Panel

The `projects` panel kind draws the Projects list and each project's page without owning any other data source:

- **List**: the title and its Add project picker, the Needs you first legend, and one row per project sorted waiting
  reviews, stopped or waiting threads, failing pull requests, working threads, then the calm ones. Each row is a
  listitem around its button and each part paints its own line as it arrives; a row whose parts are still pending says
  it is reading, and so does the list before its first answer. A row's first line is about its threads and reviews;
  a quiet project with no thread yet says `No threads yet`, otherwise `Nothing waits` with the last change when there
  is one. Pull requests are a second statement when known, or `Pull requests unknown` when a threads or reviews line is
  there too. `notRepository` and `noRemote` are facts and never lines. An unknown part is one notice above the list per
  distinct message and hint, drawn with the shared `Refusal` (`@notrecode/web-plugin/refusal`): a hint's command is
  wrapping code with a Copy button for that exact command, and its rows say the short fact (`Reviews unknown`).
  Working threads draw the accent dot; failing pull requests say `N pull requests failing`.
- **Project page**: the back button, project mark and name, the shared project actions menu and picture sheet, and a
  roving tablist built from the `project.tabs` slot (Left, Right, Home and End move the selection and focus; a tab
  whose plugin is off is absent, and an unknown tab falls back to the first). Events a tab item emits besides a tab
  change, such as `OpenPanel` and `RunCommand`, bubble up to the page.
- **Overview**: `projects.overview` paints the review card, the working threads, the open pull requests and the last
  revision with its fetch age. Every pull request is a button that opens the `repository-pull-request` panel with its
  root and number; its check words are `Review required`, `Checks running`, `Checks failing`, `Checks passing`, and an
  unknown check says only `Checks unknown`. A section still loading says `Reading pull requests…` (and so on) without
  holding up the others. The calm state says `Nothing waits for you`, keeps history and offers New thread when
  `threads.create` is served.
- **URL and live reads**: the panel's project and tab are shareable `PanelUrl` fields. Opening a project and going
  back push a history entry, tab changes replace the current one, and the panel follows `projectsUrl.changes` so
  browser Back and Forward reopen the list or the project. Each summary part follows only its own signals: threads
  follow `threads.watch` and `runs.watch`, reviews follow `reviews.changes`, and pull requests and history follow
  forge settings and plugin reloads (they read when the panel opens). `vcs.pullRequest.overview` is asked with a
  one-minute `maxAge` so many reads share one forge answer.

## Settings

None yet: the plugin reads through the plugins that own the sources and keeps no state, so enabling or disabling it
changes nothing until a caller reads it.
