# How should a chat bot let a person approve a waiting run in one click?

The owner asked (2026-12-07) for Approve / Deny buttons under the Discord bridge's "The turn waits for an approval"
line, replaced by "Approved by @alex" once answered.

## References

1. **GitHub's Slack app, deployment approvals** _(recall)_: the review request is a message with the environment and
   the run, and Approve / Reject buttons. Only a required reviewer's click counts; anyone else gets a private notice.
   After a decision the same message is rewritten to say who approved, and the buttons are gone.
2. **CircleCI's Slack approvals** ([blog, 2026-12-03](https://circleci.com/blog/approve-deploys-triage-ci-failures-slack/)):
   "After confirming, the same message updates in place: the buttons are replaced with 'approved by' and the approver's
   name."
3. **Linear's Slack app** ([docs](https://linear.app/docs/slack)): synced threads are updated in place when the issue
   changes state, rather than posting a new message.
4. **slack-approval GitHub Action** ([repo](https://github.com/tgigli/slack-approval)): on timeout the buttons are
   disabled and the message says it timed out.
5. **Discord's interaction model** ([receiving and responding](https://docs.discord.com/developers/interactions/receiving-and-responding)):
   a component press is acknowledged with `DEFERRED_UPDATE_MESSAGE` (6) or answered with `UPDATE_MESSAGE` (7); after a
   deferred update, `PATCH /webhooks/{application}/{token}/messages/@original` edits the message the button sits on.
   Buttons are an action row (type 1) of buttons (type 2, style 3 success, 4 danger) whose `custom_id` (≤ 100
   characters) comes back in the press. Every HTTP interaction is signed with Ed25519 over `timestamp + body`.

## What we took

| Element                                       | Best at it                  | maocode before                   | Verdict                                                             |
| --------------------------------------------- | --------------------------- | -------------------------------- | ------------------------------------------------------------------- |
| Buttons under the request, in the channel     | GitHub, CircleCI            | a line naming `mao runs approve` | copy: Approve (success) and Deny (danger), line kept                |
| Say what is asked                             | GitHub (environment, run)   | nothing                          | adapt: the run's own approval sentence, quoted                      |
| Settle in place: "Approved by" and no buttons | CircleCI, GitHub            | —                                | copy: `✅ Approved by @alex` / `❌ Denied by @alex`, reason kept    |
| Who may click                                 | GitHub (required reviewers) | —                                | adapt: `chat-bridge.prompters`, the people who may start the turn   |
| Refuse privately, change nothing              | GitHub                      | —                                | copy: an ephemeral line, the run keeps waiting                      |
| A stale button                                | slack-approval (timeout)    | —                                | adapt: a press on an answered wait rewrites the message as answered |

What none of them needed: a button bound to one approval wait (`mao:run:<run>:approve:<wait key>`), so a stale button
never approves a later call of the same run; and the resumed turn's next approval posts its own buttons.
