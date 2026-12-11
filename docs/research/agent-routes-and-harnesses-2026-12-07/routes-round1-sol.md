OUGABOUGA

**SHOWCASE**

1. **LiteLLM** groups deployments under one model alias, with cooldowns and cross-model fallbacks. **Portkey** nests load-balanced pools inside ordered fallbacks, so account selection and model priority compose. **OpenRouter** makes automatic provider selection the default and exposes allowlists and explicit ordering when needed.

2. **Profile routes**

   ```json
   {
     "routes": [
       { "model": "flash", "accounts": { "mode": "any" } },
       { "model": "glm", "accounts": { "mode": "ordered", "aliases": ["work"] } },
       { "model": "sonnet", "accounts": { "mode": "pool", "aliases": ["work", "personal"] } },
       { "model": "gpt", "accounts": { "mode": "prefer", "first": "personal" } }
     ]
   }
   ```

   Try each model’s eligible accounts before advancing on retryable failures. `any` discovers compatible accounts at call time and rotates through them. `pool` rotates through the listed accounts. `ordered` follows the list. `prefer` tries the named account first, then rotates through the other compatible accounts. Aliases resolve locally. Show missing aliases as skipped and exclude exhausted accounts until their quota resets. An omitted `routes` inherits the installation default.

3. **UI.** Picking a model adds an **Any account** row immediately. Expand it to choose **Selected accounts**, **Exact order**, or **Preferred account first**, then pick the accounts. Use compact rows on desktop and stacked controls with 44 px touch targets at 390 px. Keyboard-accessible **Move up** and **Move down** buttons reorder models and exact-order accounts while keeping focus on the moved item. The live preview shows the next choice and why, such as **Flash via Personal · next in rotation**, alongside skipped accounts and reset times.

4. **CLI.** Repeat `--route` in priority order to replace the configured routes for this run. A bare model means **Any account**. `--explain-route` prints the same preview.

   ```sh
   --route flash --route glm=ordered:work \
     --route sonnet=pool:work,personal --route gpt=prefer:personal
   ```

5. **Skip** weights, per-profile cooldown knobs, and a second implicit fallback chain. **Try** letting the preview simulate an exhausted quota bucket. It shows when two credentials share a limit and would become unavailable together.
