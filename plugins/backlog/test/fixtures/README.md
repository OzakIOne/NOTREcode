# Linear's GraphQL schema, vendored

`linear-schema.graphql` is Linear's public GraphQL schema, copied verbatim. `test/linear-schema.test.ts` builds it and
validates every document `src/linear-tracker.ts` sends against it, so a typo in a query or a field Linear renamed fails
the test instead of failing the first sync against a real workspace.

| What    | Value                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------- |
| Source  | `linear/linear`, `packages/sdk/src/schema.graphql` — https://github.com/linear/linear                               |
| Commit  | `31f4dd9db7020b6c6a472b7cdf58be900115a02d` (chore(release): update schema and version packages (#1347), 2026-11-25) |
| Fetched | 2026-11-30                                                                                                          |
| SHA-256 | `ee3d23e0c68f31f5297f752e86003592e6c7c7c440559a979a785516298fbc2a`                                                  |
| Size    | 1 597 034 bytes, 46 361 lines                                                                                       |

The command that produced it:

```sh
curl -sSL -o linear-schema.graphql \
  https://raw.githubusercontent.com/linear/linear/31f4dd9db7020b6c6a472b7cdf58be900115a02d/packages/sdk/src/schema.graphql
```

Never hand-edit the file: refreshing it means re-running that command against a newer pinned commit and updating this
table. Nothing at runtime reads it; only the test does.

The schema documents `WorkflowState.type` as a `String!` whose value is one of `triage`, `backlog`, `unstarted`,
`started`, `completed`, `canceled`, `duplicate` in the field's own description — there is no enum to check. The test
reads that sentence out of the schema and asserts the values the tracker treats as closed are among them, so a value
Linear renames shows up as a red test rather than as an issue that never reads as done.
