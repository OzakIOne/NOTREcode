OUGABOUGA

**SHOWCASE**

**A. Products worth copying**

1. ⚠ **Portkey configs** have the best data model. A strategy (`fallback` or `loadbalance`) holds targets, and targets can nest. That one recursive shape covers both spreading load and ordering, across models and keys.
2. ⚠ **OpenRouter provider routing** has the best small knobs: `order`, `allow_fallbacks`, `only`/`ignore`, `sort`. The default needs no config. You name a provider only to pin it.
3. ⚠ **LiteLLM Router** handles accounts best. Several deployments share one model name, and the router picks among them (shuffle or by usage). An account that fails cools down and is skipped automatically. Cross-model `fallbacks` sit on top.
4. ⚠ Editor model pickers (Cursor, Zed) are weak at routing. Copy only their one-click model pick.

All from memory, not re-checked against current docs.

**B. Data model**

```json
{
  "route": [
    { "model": "flash", "accounts": { "pick": "spread", "use": [], "rest": "any" } },
    { "model": "glm", "accounts": { "pick": "order", "use": ["acct:x"], "rest": "none" } }
  ]
}
```

1. The four modes come from `pick` × `use` × `rest`:
   1. Any account = `spread`, `[]`, `any`. This is the default, so `accounts` can be left out.
   2. These accounts, spread = `spread`, `[a,b]`, `none`.
   3. Exact order = `order`, `[a,b]`, `none`.
   4. One first, then any = `order`, `[a]`, `any`.
2. Array position sets the order across models.
3. Portable config: `use` takes `acct:<label>` or `tag:work`. On a machine without that account, the entry is skipped and a warning shows. `any` reads the live account list, so new accounts are picked up without editing profiles.

**C. UI**

1. Each route is one row: `[≡] flash · Any account ▾ · ● runs now`.
2. The account chip opens a popover (a bottom sheet at 390 px). It has a segmented control (Any, Spread, Order, First+any) and an account checklist. In Order mode the checklist can be reordered.
3. Keyboard: `Alt+↑/↓` reorders rows, `Enter` opens the chip, `Del` removes a row.
4. The dot marks the route that would run now. Other rows show a short reason: `quota · resets 14:20`, `outage`, `missing here`.
5. Adding a model adds a row with Any account, so the common case stays one click.

**D. CLI**

```
--route flash              # any
--route flash@a,b          # spread
--route flash@a>b          # order
--route flash@a>*          # a first, then any
--route flash --route glm@x
tool route explain         # resolved chain + skip reasons
```

**E. Skip / extra idea**

1. Skip weights, latency or price sorting, and per-request overrides. This is your own set of subscriptions, so it doesn't need gateway-scale tuning.
2. Idea: spread should favor the account whose quota resets soonest. Quota that is about to reset is lost if unused, so spending it first wastes less. The tool already knows each account's quota windows.

**FEEDBACK NEEDED**

1. Should the installation-wide model chain become just the default `route`, with profiles replacing it, so there is one concept?
