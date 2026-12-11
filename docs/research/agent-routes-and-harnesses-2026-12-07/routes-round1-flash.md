1. **Best UX/data models:** **LiteLLM Router**—strongest data model: named model groups contain multiple deployments/accounts, load-balancing strategies, ordered fallbacks, and cooldowns. **Portkey**—clean config/UI for targets, fallback/load-balance strategies, aliases; good mental model. **OpenRouter**—best simple provider-preference UX (`order`, `allow_fallbacks`, `sort`) but provider-level, not account-level. Editor pickers (Continue/Zed) are good for one-click model choice but ignore account fallback; borrow their quick picker.

2. JSON (portable; account aliases resolve locally to credentials):

```json
{
  "version": 1,
  "routes": [
    { "model": "flash", "accountMode": "any" },
    { "model": "glm", "accountMode": "exact", "accounts": ["x"] },
    { "model": "kimi", "accountMode": "spread", "accounts": ["work", "personal", "api"] },
    { "model": "qwen", "accountMode": "prefer_then_any", "accounts": ["work"] }
  ]
}
```

Modes: `any` (all eligible, auto-includes new), `spread` (listed aliases, unordered), `exact` (ordered), `prefer_then_any` (first listed, then any). Array order is cross-model order. Machine-local map: alias→credential/account.

3. **UI:** Route list rows: model, mode chip, account chips, “runs now” badge. Click/Enter opens inspector; keyboard: ↑/↓ select, Alt+↑/↓ reorder, Enter edit, A/S/E/F set mode, C edit accounts. Top “Run now” explains: “flash → personal — work cooling until 14:30; api no quota.” Phone: same list, bottom-sheet editor. “Add model” defaults to `any`, one click.

4. **CLI:**

```sh
agent route add flash --any
agent route add kimi --mode spread --accounts work,personal,api
agent route add glm --mode exact --accounts x
agent route add qwen --mode prefer --accounts work
agent route move glm --before flash
agent route explain
agent --config ~/.agent/routes.json
```

5. **Skip:** secrets in portable config, duplicate per-account profiles, drag-only ordering, graphical route maps, embedding quota windows in profiles. **Idea:** a 24-hour “failover timeline” dry-run using local quota windows, plus a temporary 30-minute route pin after repeated failures.
