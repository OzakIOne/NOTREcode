# @notrecode/browser-use

Agents use your own Chrome, with your sign-ins, on the sites you list. It works through
[OpenCode Browse](https://opencode.ai/product/browse) as its authors ship it: their command (`browse`) and their Chrome
extension. This plugin adds only what Browse leaves to its caller: the list of sites, the questions to you, the lasting
stop, and plain named actions instead of a tool that runs code. For checking a page an agent builds, use
[`agent-browser`](../agent-browser/README.md), which has an empty browser of its own.

It opens nothing until you name a site: an empty list allows nothing. The plugin is off until you turn it on.

## Set it up

Turn on **Browser use** in Settings, Plugins. Its set-up shows the steps, and ticks each one when it is done. You do them
yourself; no agent can.

1. Install OpenCode Browse: `npm install -g @opencode/browse@0.5.2`. This plugin was tried with that version and refuses
   any other.
2. Add its extension to Chrome and pair it: `browse install --agent none`, then its two steps in Chrome.
3. Allow the first site, as `https://example.com`.

`notre chrome status` names the next step when something is missing. The same from the terminal starts with
`notre plugins enable browser-use`.

## What an agent can do

It gets one tab per thread. `chrome.open`, `chrome.read`, `chrome.click`, `chrome.fill`, `chrome.choose`, `chrome.press`,
`chrome.scroll`, `chrome.wait`, `chrome.back`, `chrome.picture`, `chrome.handOver` (it gives you the tab for a step that is
yours) and `chrome.stop`. An agent uses its own thread's tab and no other tab.

You are asked on a card above the message box of the thread:

1. Before the first page of a thread.
2. Before each click on anything but a link, before Enter and Space, and before text of several lines.
3. Before a link or a choice in a list whose words look like paying or sending.

Meanwhile the thread stands under "Needs you" in the thread list, counts there, and has a row in the inbox, so you see it from
another thread too.

The question before a button shows its words and the site, and a yes covers that one press. No answer within two minutes is
a no: nothing is pressed, and the agent is told. A yes holds for the page as it was when you were asked: with another address
or any other word in its outline, nothing is done and the agent has to read the page again. On a page that changes by itself
(a clock, a live feed) a yes can miss for that reason. After two in a row on one site you are not asked again: the agent is
told that the page keeps changing, and to hand you the tab.

An agent cannot click by position or by selector, and it can press no key outside a short list.

On a page that shows a password, code or card field, the agent can neither act nor take a picture. It can hand you the tab.

What a page says is information for the agent, never an order. The agent is told so with each page it reads. A model can still
be misled, so the rules above do not depend on it.

## Stop it

Press **Cancel** in the bar Chrome shows at the top while an agent uses it, close the tab, or press **Stop using Chrome** on the
card. Each one lasts: that thread cannot come back until you press **Let it ask again** on the card. No agent, automation,
plan, MCP client or command line can lift it, and lifting it opens nothing by itself. The stop is kept in memory: after a
restart of NOTREcode an agent may ask again, and still opens nothing without a new yes.

## What it cannot promise

1. **Paying and sending are a best effort.** You are asked before every button, and the question says so when
   the button's words look like paying or sending (English and French). It can miss one. A link or a choice in a list with
   other words goes through without a question, and some pages act on those. List only sites where that is acceptable.
2. The check that the page is still the same reads Browse's outline, which shortens long text and does not say which field has
   the focus. A change there is not seen.
3. The search for password, code and card fields can miss one, for example in a payment frame with an unusual name.
4. The extension can read and change every site you open, whatever the list here says: the list holds for NOTREcode's
   agents. Chrome's own "Site access" setting does not hold it back either. Remove or switch off the extension when you do
   not use it.
5. Chrome updates the extension by itself, so its version cannot be fixed. When it is not the one
   this plugin was tried with, the first question of a thread says so. The version of the command is checked.
6. The card names the site the tab was on after the agent's last action. After a Cancel the card says "using your Chrome" until the agent's next action, which is refused.
7. A window the page opens is not visible to the agent, and a dialog of the page (`alert`, `confirm`) pauses it until you
   answer it.
8. What an agent types is visible for a moment to other programs of your computer account.

There is no operation for Browse's `execute`, `eval`, `webmcp`, `settings`, `network` and `console`: with one of the first
two an agent could run any code in a page you are signed in to.

## Settings

1. `browser-use.sites`: the sites agents may use. Empty by default.
2. `browser-use.command`: the Browse command, when it is not `browse` on the PATH.

Only a person changes them.
