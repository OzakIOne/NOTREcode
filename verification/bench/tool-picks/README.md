# First tool choice

On 2026-12-27 the full profile's progressive MCP list went from 3,580 to
3,417 o200k_base tokens (−163, 4.6%). Both runs picked 25/25 expected tools.
The ten largest descriptions by tokens changed. Names, order, input schemas
and the shortest description stayed identical. Safety conditions still apply.

The baseline was e4ba541b. Each capture used the MCP portion of
apps/cli/test/tool-context.system.test.ts in isolation on emi, with a scratch
home and project, the built CLI and client some-agent. Runs 7cd8e922aaa43d74
and 25eacb6ee31372b7 printed the decoded tools/list array. The benchmark
counts compact UTF-8 JSON with Unicode characters counted as code points.
The array includes brackets and separators. The tokenizer is a proxy for
model cost. Provider wrappers and the deferred catalog are excluded.

| Tool           | Characters before → after | Tokens before → after | Description tokens before → after |
| -------------- | ------------------------: | --------------------: | --------------------------------: |
| inbox.list     |               1189 → 1016 |             290 → 245 |                          134 → 89 |
| messages.send  |               3745 → 3675 |             959 → 940 |                           87 → 68 |
| runtime.info   |                 432 → 337 |               91 → 72 |                           71 → 52 |
| tools.search   |               1267 → 1198 |             308 → 289 |                           64 → 45 |
| tools.call     |                 530 → 480 |             118 → 108 |                           59 → 49 |
| threads.list   |               2258 → 2213 |             525 → 510 |                           47 → 32 |
| tools.describe |                 489 → 439 |             113 → 102 |                           42 → 31 |
| messages.list  |               2718 → 2670 |             652 → 634 |                           40 → 22 |
| threads.create |               1547 → 1522 |             369 → 365 |                           19 → 15 |
| runs.get       |                 303 → 288 |               70 → 67 |                           18 → 15 |
| threads.get    |                 353 → 353 |               84 → 84 |                           10 → 10 |
| Array          |             14843 → 14203 |           3580 → 3417 |                         591 → 428 |

## Repeat

Run the named CLI system test with NOTRECODE_TOOL_PICKS=1 in its environment.
Save the JSON array following PICKS= as tools.json in a fresh directory
for each version. From the repository root, for each directory run

    uv run --with tiktoken python verification/bench/tool-picks/eval.py .tmp/tools/2026-12-27/before

This spends one codex-1 request per version using the official Codex CLI
with gpt-6.3-astra at low effort. The model sees only the catalog and the
same 25 alphabetized requests in one batch, without answer keys. It returns
names in choices.json. The script prints counts and any misses. Keep edits
only if the number correct holds or improves. This measures classification
in one batch, not independent tool calls, arguments, or execution safety.
