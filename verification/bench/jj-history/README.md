# jj history

What jj's saved history costs a repository that many workspaces share, and what dropping the old part gives back or loses.
The measurements below used a separate copy. The original rehearsal scripts are in revision
`f8c6a49661f9`. They rely on polling for landing checks and are omitted here. The two lock readers only observe.

## Who holds the lock on the live repository

```sh
perl watch-lock.pl <repository>/.jj/repo 600   # how often and how long the shared lock is held, and by which commands
perl who-locks.pl 120                          # the jj commands that may take it, by who started them
```

## Measured

On 2026-12-24 with jj 0.48.0: 166,915 keep refs, 142,228 operations and 224 workspaces. The copy was on an M1 Pro.

|                     | before  | garbage collection only | 14 days kept  |
| ------------------- | ------- | ----------------------- | ------------- |
| time it took        |         | 148 s                   | 703 s + 490 s |
| keep refs           | 166,915 | 115,606                 | 67,345        |
| git objects         | 1.88 GB | 1.68 GB                 | 1.05 GB       |
| listed commits lost |         | 0                       | 0             |

- `jj status` took about 0.13 s before any clean-up, so the size of the history alone is not what makes it wait. The 14-day
  times were taken at a load of about 105: read them as an upper bound.
- Live, 600 s with 20 to 24 agents: the lock was held 408 times, 31.3 % of the time, median 0.36 s, longest 3.0 s. `jj log`
  began 26 % of the holds, `jj git fetch` 5.5 %.
- On a five-commit repository, a commit whose bookmark was already gone was deleted: jj's keep refs were all that held it.
  Bundle or name such commits first.

## The rehearsal: do not do it

On 2026-12-25, on the copy of the whole repository on the M1 Pro, with nothing else running there. The answer was "no".

- **It breaks jj for everyone.** `jj op abandon` gives every step it keeps a new id, while each workspace still remembers its
  old one, whose own parents `jj util gc` deletes. The first command in any older workspace writes a step onto that broken
  chain. From then on every jj command in every workspace fails with "Failed to load an operation", `jj workspace
  update-stale` too. A tiny repository reproduced the same failure.
- Without the deletion (steps younger than jj's two weeks) the tiny repository stayed readable, but an old workspace asked for
  `update-stale`, and that took the unsaved file out of the folder. The edit was still in a commit that only a keep ref held.
- jj would stand still for at least 16 minutes: 588 s for `op abandon` and 370 s for `gc`. It needs at least 3.4 GB more
  before it frees any.
- The way back works: with the clone aside put back, none of 2,276 bookmarks, 235 workspaces, 6,637 unlanded changes and
  378 listed commits was missing.
- Commands would not wait less. Ten commands started together held the lock for, in total:

|          | everything, round 1 | everything, round 2 | 14 days, one round |
| -------- | ------------------- | ------------------- | ------------------ |
| describe | 2.47 s              | 2.06 s              | 2.71 s             |
| new      | 2.01 s              | 2.00 s              | 1.88 s             |
| push     | 1.50 s              | 2.32 s              | 1.55 s             |
| fetch    | 1.40 s, 7 failed    | 1.29 s, 9 failed    | 1.29 s, 3 failed   |

What helped was fewer commands that take the lock: on the live repository it was held 31.3 % of ten minutes before three
such fixes and 20.0 % after, with more agents running after.

Not tried: moving every workspace to the new steps before the deletion, with all agents stopped.
