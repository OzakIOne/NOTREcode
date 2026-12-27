---
readme: plugins/browser-use/README.md
---

Your own Chrome, for agents, through the OpenCode Browse extension: they use the sites you list, in a tab of their own, with your sign-ins. You are asked before the first page and before each button, wherever you are in NOTREcode, and one press stops them until you say go on. A button whose words look like paying or sending is marked, as a best effort, so read what you allow.

## Use cases

1. **Get something from a site that knows you**: list `https://github.com`, then ask an agent to sum up the reviews that wait for you there. It asks once, opens a tab of its own and reads it.
2. **Fill a form and send it yourself**: the agent types into the fields; the button that sends waits for your yes on the card above the message box.
3. **Do the private step**: on a sign-in or payment page the agent cannot act. It gives you the tab, and goes on when you press Continue.
4. **Stop it**: press Cancel in Chrome's bar, or Stop using Chrome on the card. The agent cannot come back until you press Let it ask again.

## Key settings

1. `browser-use.sites`: the sites agents may use, each as `https://example.com`. Empty by default, which allows nothing.
2. `browser-use.command`: the Browse command, when it is not `browse` on the PATH.
