# PoC: a price tag before Send

**Dropped 2026-12-05**: the quote cannot be accurate on subscriptions or first turns; numbers in
[price-tag-accuracy-2026-12-05.md](price-tag-accuracy-2026-12-05.md). The plugin and its screenshots were deleted.

Owner round 20, night of 2026-12-05. Brief: no harness quotes the cost of an action before it runs (synthesis G3, O5);
every usage row is after the fact. Quote the next turn in the composer, ranges not false precision, `?` when unknown,
and make Send ask once when the turn is expensive.

## What it does

1. **`usage.quote { thread, model?, account?, fanout?, draftChars? }`** (query, exposed as a tool): the next turn as
   ranges — tokens, micro-dollars, the share of the paying account's current quota window, every budget's percent
   after it, and a `warn` reason. It reads seven operations by id (`agent.context`, `usage.thread`, `usage.report`,
   `models.list`, `models.account`, `accounts.list`, `budgets.status`), each decoded locally, so any of those plugins
   off leaves the rest of the quote standing. It spends no tokens and starts no process.
2. **The math** (`plugins/price-tag/src/quote.ts`, pure):
   1. prompt = `agent.context` estimate + `draftChars / 4`;
   2. calls per turn = 1 … the thread's recorded calls per turn (1 … 3 before any turn);
   3. output per call = lowest … highest per-hour average over the thread's last 12 recorded hours (200 … 2,000 before
      any turn);
   4. cost: first call pays the uncached prompt and reads the cached prefix (only when the thread already hit the
      cache), later calls re-send the prompt as cached input; output at the output price; `null` without a price;
   5. quota share: the shortest plan window of the paying account, calibrated as `usedPercent ÷ tokens recorded on that
      account since the window opened`; `null` until the window took something;
   6. warn when the high end takes more than 50 % of the window or brings a budget to 80 % or more;
   7. `fanout` multiplies tokens, cost and share (Best-of ×N).
3. **The chip** (`thread.composer.end`, before the model picker): `~6k tok · ~$0.02 · 4 % of claude-1`, `$?` and `? %`
   for unknowns. The tooltip lists the basis and the Best-of ×3 price. Warning colour when `warn` is set.
4. **Phone**: the 390 px control row was already full (the tools chip is clipped in the existing baseline), so on a phone
   the same island draws on the meter line under the card (`thread.composer.meter`): `Next ~6k tok · ~$0.02`.
5. **Send asks once**: the chip emits a new `IslandEvents.SendCautioned { reason }`; the thread view keeps one caution per
   thread; the first Send while it stands shows the reason in the composer's error line and keeps the draft; the next
   Send sends. The thread is not asked again until the caution lifts.
6. **Typing**: the shell hands `thread.composer.end` / `.meter` items a `draftChars` parameter in 1,000-character steps,
   so the quote follows the draft without costing a keystroke anything.

## Screenshots

Desktop 1280 and phone 390, scratch home, scripted model.

| State                                 | Desktop                                                                             | Phone                                                                       |
| ------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| No price known (`$?`)                 | ![](../../apps/web/artifacts/poc-2026-12-05/price-tag/01-unknown-price-desktop.png) | —                                                                           |
| Priced, after a long draft            | ![](../../apps/web/artifacts/poc-2026-12-05/price-tag/02-priced-desktop.png)        | ![](../../apps/web/artifacts/poc-2026-12-05/price-tag/02-priced-phone.png)  |
| Past a thread budget's 80 % (warning) | ![](../../apps/web/artifacts/poc-2026-12-05/price-tag/03-warning-desktop.png)       | ![](../../apps/web/artifacts/poc-2026-12-05/price-tag/03-warning-phone.png) |
| First Send held with the reason       | ![](../../apps/web/artifacts/poc-2026-12-05/price-tag/04-asked-desktop.png)         | ![](../../apps/web/artifacts/poc-2026-12-05/price-tag/04-asked-phone.png)   |

## Proof

1. `pnpm exec vitest run plugins/price-tag/test/quote.test.ts` → 6/6: the math on a fixed $3 / $15 / $0.30 price and fixed
   quota readings (cost 100,800–150,330 µ$, share 0.4–0.8 %), fan-out ×3, the window and budget warnings, `?` for
   unknowns, and the operation in a kernel where the seven operations answer, or are all absent.
2. `NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run apps/web/test/price-tag.system.test.ts` → 1/1: `$?` without a price,
   priced after `models.prices`, the chip moves with the draft, Send stays on screen at 390 px, warning after a thread
   budget, first Enter held with "Send again to start it.", second Enter sends.

## What worked

1. Reading other plugins by operation id with local "lite" decoders: no package dependency on agent-loop, ai-accounts or
   budgets, and the all-off kernel test proves the quote degrades instead of failing.
2. The window calibration (percent per recorded token) gives a real share for subscription accounts whose windows report
   only a percent, and honestly says `?` until it can.
3. A typed island event for the caution kept "Send" a person's decision inside the core composer, with no plugin able to
   send or block on its own.

## What did not work, and every attempt dropped

1. **Following the draft through `drafts.watch`** (the composer's CRDT draft, debounced 600 ms). Dropped: the composer
   only binds the shared draft once a second person watches the thread, so a lone user's typing never reaches it, and the
   chip's `drafts.open` would have created a draft row as a side effect. Replaced by the bucketed `draftChars` param.
2. **Server-side ask: an `admit` guard on `agent.run` returning `Verdict.ask`.** Not built: the web Send posts the message
   (`messages.send`) before `agent.run`, so an `ApprovalRequired` would leave a posted message with no turn and no way
   to approve from the composer. Replaced by the client-side `SendCautioned` hold.
3. **Phone chip in the control row, shortened to the price alone** (`~$0.02`). Tried, screenshot looked at: Send stayed on
   screen but the row's `+` was squeezed to a sliver. Moved the phone seat to the meter line.
4. **Phone chip in the control row at full length.** Tried first: Send was pushed off the 390 px screen. The test now
   asserts Send stays inside the viewport.
5. **Budget for the warning through `budgets.set`.** The dev server does not expose it over HTTP; the test writes
   `budgets.budgets` through `config.set` instead (the same budget, as config).
6. **Pricing the scripted model through `models.prices`** first failed: the scripted provider was built without the
   models settings, so `models.prices` never reached it. Fixed at the cause in `capability-builtins` (its own revision):
   the scripted provider now gets `ModelsConfig` like every real provider.
7. **Best-of ×N and workflow launch buttons showing the multiplied price.** Not built: neither panel has a slot on its
   launch button. The operation takes `fanout` and the chip's tooltip shows the ×3 price; the buttons need a
   `best-of.launch.meta` / `workflows.launch.meta` slot.

## Honest scope and open questions

1. The estimate is per turn, not per call chain: a later call also re-sends the earlier calls' output, which the
   quote ignores (it under-counts long tool loops).
2. "Calls per turn" uses the thread's average as the high end; a thread whose turns vary a lot deserves a percentile.
3. The quota share is calibrated on tokens this installation recorded; work on the same account from another machine
   makes it read high.
4. "Over 50 % of the window" is read as "this turn alone could take more than half of it"; should it instead be "the
   window would end above 100 %" or a configurable threshold?
5. The ask uses the composer's error line (danger colour); a dedicated caution notice in the warning colour would be
   calmer — should the core composer grow a notice kind for it?
6. The CLI surface (`mao usage quote`) and MCP tool come from the exposure declaration but were not recorded for an
   off-by-default plugin.

## Recommendation

**Iterate.** The quote and the ask-once seam are sound and cheap (seven reads, no tokens). Before keeping: launch-button
slots in Best-of and workflows, a warning-coloured caution notice instead of the error line, and a decision on the window
threshold. Keep it off by default until a week of real use shows the ranges are not too wide to be useful.

## Decisions (2026-12-05, maocode lead)

1. DECIDED: the warning is about running out, not one turn's size. `usage.quote` projects where the paying account's
   window ends at the pace it was used so far (used percent over the share of the window gone by, floored at a tenth,
   plus this turn's high end: `quota.projectedPercent`) and warns past 100 %, or when the turn would take a budget past
   its 80 % mark. The "this turn takes over half the window" rule is gone (`plugins/price-tag/test/quote.test.ts`).
2. DECIDED: every figure on the chip reads `~`: it is an estimate.
3. DECIDED: Send holds once per thread: the first Send on a thread asks, and that thread is not held again on the page,
   even when the caution lifts and comes back (`apps/web/test/thread-view-part.test.ts`).
4. DECIDED: the plugin stays off by default.
5. Still open: launch-button slots in Best-of and workflows, and a warning-coloured caution notice instead of the error
   line.
