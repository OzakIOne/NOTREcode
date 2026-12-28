# Should a subagent have a time limit? (2026-12-27)

Owner, 2026-12-23: "i dont think we should have a global limit tbh cause some subagent could (reall) take hours/days and thats fine but most dont, so maybe an optional time limit could be set at creation time or later on".

**Answer.** Yes, on one subagent, off by default, with no global setting. All time counts. At the limit it stops, its work is kept, its coordinator is told once and nothing starts it again but a message.

## References

| Product                                                                                  | Copied                                                                      | Skipped                                     |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------- |
| Kubernetes Jobs ([docs](https://kubernetes.io/docs/concepts/workloads/controllers/job/)) | `activeDeadlineSeconds`: ends the whole job, with a reason of its own       | A retry count beside it                     |
| Slurm ([docs](https://slurm.schedmd.com/scontrol.html))                                  | The limit of one running job is changed or taken away                       | Only the operator may make it longer        |
| Temporal ([docs](https://docs.temporal.io/encyclopedia/detecting-workflow-failures))     | No limit by default, and the advice against one where a cause can be mended | Separate clocks for waiting and for running |

## Council

Two rounds, claude-opus-5-6 and gpt-6.3-astra. The last round scored 6 and 8 out of 10. The six changes Opus asked for before a 9 are in: the whole subtree is marked before anything is stopped, a stop that was interrupted is taken up again, the limit goes away once the subagent has finished, minutes count again from the moment a limit is set, only the coordinator, a thread above it or a person may change it, and the first message names the end as an absolute time.
