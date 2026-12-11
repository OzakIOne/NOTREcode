1. **Change:** Make the row switch explicitly **Enabled** (exclude the whole route), not “fallbacks”; the ordered list already defines fallback order. Keep account IDs stable in config, not display names. Clarify retry: quota/auth refusals should advance to the next acceptable attempt and suppress further attempts on that account for account-wide failures, not only when the immediate next attempt differs. Normalize duplicate `account: omitted` vs `{mode:"any"}` to one canonical form (accept the other only for migration). Tighten chip labels: pool = “Mathias/Alex (best first)” vs order = “Mathias → Alex”. Add schema version.

2. **Drop from my round 1:** I drop my push for a separate canonical mode+account-list schema/DSL and any second representation of account choice. One route object should be canonical; string/grammar are sugar only.

3. **String grammar:** Complement, never replace. Canonical config should remain object/string-pin; CLI may accept `*`, `a`, `a|b`, `a>b`, `a>*` as convenience sugar, with JSON as generated/primary form. Do not overload the existing config `account` string (already means pin) with compact grammar unless prefixed or in a separate `accountExpr` field; otherwise IDs with `>|*` become ambiguous.

4. **Score:** 8/10. Strong resolution model and UI, but switch semantics, retry rules, and grammar/canonicalization need sharpening.
