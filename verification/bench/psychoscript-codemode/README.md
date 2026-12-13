# Code-mode backends: process sandbox against psychoscript

`main.ts` times `plugins/codemode`'s sandbox (a fresh `node --permission` child per program) against
[psychoscript](https://github.com/anomalyco/psychoscript) (MIT), a confined JavaScript interpreter that runs in the
host process: a `return 1` program and a program making 10 sequential tool calls, plus psychoscript's cold import and a
fresh `node` per psychoscript program. psychoscript is not a dependency: install it in a scratch directory with
`--ignore-scripts` and pass its entry with `--psychoscript` (the header of `main.ts` has the commands).

```bash
node verification/bench/psychoscript-codemode/main.ts --runs 10
```

Numbers (Apple M4, Node 24.11.1, psychoscript 0.12.0, load average 26–27, 2026-12-05), median ms: sandbox 171–238 per
program with or without 10 calls; psychoscript warm 0.4–0.6; psychoscript cold import 233–302 once per process; a fresh
`node` running psychoscript 229–298. Verdict: [plans/15-inspiration.md](../../../plans/15-inspiration.md) PS1.
