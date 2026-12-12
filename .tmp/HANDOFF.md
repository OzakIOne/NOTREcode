# HANDOFF — plans/17 verification-debt: 5 unit tests (2026-12-12)

## Done

One commit: five new unit tests next to the code they cover, and each plans/17 row names its test while staying
**unverified** (no test was run on this Mac: helper rule 28 forbids test batches here).

| Row | Claim (oldest open rows whose claim a unit test alone can prove)                        | Test file                                                                       |
| --- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| A6  | Account fallback recognizes refusals by their CLI text                                   | `plugins/agent-runtimes/test/refusal-text.test.ts` (exports `refusalOf`)         |
| T10 | `notre upgrade` prints the right command for npm, pnpm, nix and Bun-binary installs        | `apps/cli/test/upgrade.test.ts` ("the command it prints for each install kind")   |
| EX1 | A `Formatter` render spec renders (shared engine half: CLI/TUI/web all read it)          | `packages/runtime-contracts/test/render-formatter.test.ts`                       |
| X5  | The scripted provider's token estimates are honest (4 chars/token)                       | `plugins/models/test/scripted-usage.test.ts`                                     |
| Q11 | Every shared component has a kit entry with at least one example (catalog half)          | `packages/web-plugin/test/kit-entries.test.ts`                                   |

Why the earlier rows were skipped: M1–M5, C1–C9, A1–A5 need real providers/CLIs (or a signed-in profile); D1–D6 need a
deploy or workerd; W* need a browser or phone; E1/L2/P5/system rows spawn processes; R3 is not implemented; T3/T-TUI1/
T-TUI4 need a PTY or a real terminal; T-TUI2, BL4, L3, X3, QF1 and X2 already have a test (their rows are stale, worth a
separate cleanup pass); T16 and Q6 already name an existing case.

## Left

1. Run the five files on cachyos (below); a red is a real finding, then fix the test or the code.
2. After a green run, strike the five rows through and date them ("**Proven 2026-12-…** by `<file>`"), like the other
   proven rows.
3. `refusalOf` is now exported from `plugins/agent-runtimes/src/turn.ts` only for its test; if knip flags it, the test is
   the importer, so it should count as used.
4. EX1 is only half proven (shared renderer): the CLI fixture plugin with a formatter operation in
   `apps/cli/test/generated.test.ts`, plus the TUI and palette draws, are still missing.
5. Q11's reverse half (every shared component is registered) stays with the quarantined
   `plugins/ui-kit/test/coverage.test.ts`; a fast catalog-only case is what landed.
6. Stale rows to re-check in a later pass: L3, T-TUI2, X2, X3, BL4, QF1 (each already has a test on main).

## Verification command (cachyos)

```
CI_HOST=cachyos bash /Users/astahmer/dev/maocode-threads/lead-tools/briefs/remote-test.sh /Users/astahmer/dev/maocode-threads/agent-web-ux-l6-5 ./node_modules/.bin/vitest run plugins/agent-runtimes/test/refusal-text.test.ts apps/cli/test/upgrade.test.ts packages/runtime-contracts/test/render-formatter.test.ts plugins/models/test/scripted-usage.test.ts packages/web-plugin/test/kit-entries.test.ts
```

Expect the five files green; nothing was run locally (no tests, no typecheck, no build on this Mac).
