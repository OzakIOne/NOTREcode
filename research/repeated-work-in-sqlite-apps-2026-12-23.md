# Finding work that is done again and again, 2026-12-23

The decision: which check keeps a read from growing with the history once the known ones are fixed, and what it counts.
Constraints: it runs with the unit tests, never judges time, names the operation and the statement, and does not go red
when someone adds one unrelated query.

## What the references do

All read in their documentation on 2026-12-23; none was run here.

| Reference                                                                                                    | How it finds repeated work                                                                                                                                                                                      | Taken                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [n_plus_one_control](https://github.com/palkan/n_plus_one_control) (Ruby)                                    | Runs the same code on populations of 2 and 3 and fails when the number of queries differs. An exact count is hard to keep: "there is a big chance of adding more queries, not related to the system under test" | The same read on two sizes, compared with itself, never with a fixed number                                                                   |
| [Prosopite](https://github.com/charkost/prosopite) (Ruby)                                                    | Same statement (values removed) more than once from the same call stack. Found cases are recorded in a to-do file, so only new ones fail                                                                        | A short allow list, each entry with its reason. The call-stack rule is for finding causes: our traces already give the parent                 |
| [Sentry, N+1 queries](https://docs.sentry.io/product/issues/issue-details/performance-issues/n-one-queries/) | In production: sequential, similar spans, usually more than five, over 50 ms together                                                                                                                           | Nothing in the test (it is a time threshold). It is the shape of the live check we did by hand with the trace counts per parent               |
| [SQLite, EXPLAIN QUERY PLAN](https://sqlite.org/eqp.html)                                                    | `SCAN` walks every row, `SEARCH` a subset; `USE TEMP B-TREE` is a sort. "Applications should not depend on the output format"                                                                                   | The plan of every statement the reads really ran, on the large history. The pinned SQLite makes the format risk one red test after an upgrade |
| [SQLite, statement counters](https://sqlite.org/c3ref/c_stmtstatus_counter.html)                             | `FULLSCAN_STEP`, `SORT`, and `VM_STEP`, "a proxy for the total work done"                                                                                                                                       | Not available: `node:sqlite` does not expose them. They would be the best measure                                                             |

## What we do

1. One genuine thread is multiplied inside the database into a small and a four times larger history, both past the page limits.
2. Every read operation whose input is known runs on both. Statements, rows and characters answered by SQLite may not double.
3. Every statement seen is explained on the large history: a whole read of a large table fails.

## What it cannot see

1. Rows a `SEARCH` visits and drops: only the rows returned are counted. `VM_STEP` would show them.
2. A repeat over time (a timer, a retry, a stream that answers each event): it asks each read, it does not wait. The live
   trace counts by hour, caller and parent stay the way to find those.
3. Reads with inputs it cannot guess, and the writes.
