---
readme: plugins/projects/README.md
---

One bounded read of a project's work for the Projects page: `projects.summary` answers one part for up to 50 projects at once, with each unavailable source or failed project named as `Unknown` with the next step. Exposed to `@admin` only.

## Use cases

1. **A project list that sorts by what needs attention**: one read per part for the projects the list shows; waiting reviews, failed or waiting threads and failing pull requests rise above calm projects, and a project whose source plugin is off says why instead of showing zero.
2. **An overview page that fills in as it loads**: the page issues one `projects.summary` call for threads, one for reviews, one for pull requests and one for history, painting each part when it arrives and keeping the last answer beside its age when a source fails.
3. **A project without a token or a working copy**: pull requests need a token and a forge remote, history needs a jj or git repository; the summary says `noToken` or `notRepository` with the command that fixes it, never a misleading empty count.
