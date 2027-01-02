import { buttonClasses } from './button-classes.ts'
import { closeButton, dialogClasses } from './dialog-chrome.ts'
import { type KitEntry, kitLayout } from './kit.ts'

export const cloudSheetKit: KitEntry = {
  id: 'cloud-sheet',
  title: 'Cloud sheet',
  group: 'Overlays',
  source: "import { CloudSheetDialog } from '@notrecode/web-plugin/cloud-sheet'",
  covers: ['@notrecode/web-plugin/cloud-sheet'],
  description:
    'The sheet a provider cloud opens before anything is sent: the exact message, what leaves the machine and who pays, and one Send that stays disabled until the plan for those fields has arrived. An unsure start locks Send until a person checks it on the provider.',
  keywords: ['cloud', 'codex', 'claude', 'send', 'plan', 'unsure', 'check', 'runs on'],
  usage: 'h.div.class(dialogClasses.sheet).children(head, message, plan, h.div.class(dialogClasses.actions).children(cancel, send))',
  examples: [
    {
      id: 'ready',
      label: 'A plan arrived: Send is enabled',
      states: ['default'],
      code: "h.div.class(dialogClasses.sheet).children(head, h.p.children('Send to OpenAI'), h.div.class(dialogClasses.actions).children(cancel, send))",
      render: (h, act) =>
        h.div
          .class(dialogClasses.sheet)
          .children(
            h.div
              .class(dialogClasses.head)
              .children(h.h2.class(dialogClasses.title).children('Codex cloud'), closeButton(h, { onPress: act('Pressed Close') })),
            h.div
              .class(kitLayout.stack)
              .children(
                h.p.children('Sends to OpenAI: the message below, the repository at its commit, the account that pays.'),
                h.p.children('Fix the one thing that would stop it, then send.'),
              ),
            h.div
              .class(dialogClasses.actions)
              .children(
                h.button.attr('type', 'button').class(buttonClasses.secondary).on('click', act('Pressed Cancel')).children('Cancel'),
                h.button.attr('type', 'button').class(buttonClasses.primary).on('click', act('Pressed Send to OpenAI')).children('Send to OpenAI'),
              ),
          ),
    },
    {
      id: 'unsure',
      label: 'An unsure start: Send is locked until a check',
      states: ['disabled'],
      code: "h.div.class(dialogClasses.sheet).children(head, h.p.children('Unsure: check on OpenAI'), h.div.class(dialogClasses.actions).children(cancel, lockedSend))",
      render: (h, act) =>
        h.div
          .class(dialogClasses.sheet)
          .children(
            h.div
              .class(dialogClasses.head)
              .children(h.h2.class(dialogClasses.title).children('Codex cloud'), closeButton(h, { onPress: act('Pressed Close') })),
            h.div
              .class(kitLayout.stack)
              .children(
                h.p.children('The last message may have arrived. Check on OpenAI before sending again.'),
                h.div
                  .class(kitLayout.row)
                  .children(
                    h.button.attr('type', 'button').class(buttonClasses.secondary).on('click', act('Pressed Still running')).children('Still running'),
                    h.button.attr('type', 'button').class(buttonClasses.secondary).on('click', act('Pressed Ended')).children('Ended'),
                    h.button.attr('type', 'button').class(buttonClasses.secondary).on('click', act('Pressed Not there')).children('Not there'),
                  ),
              ),
            h.div
              .class(dialogClasses.actions)
              .children(
                h.button.attr('type', 'button').class(buttonClasses.secondary).on('click', act('Pressed Cancel')).children('Cancel'),
                h.button.attr('type', 'button').attr('disabled', '').class(buttonClasses.primary).children('Unsure: check on OpenAI'),
              ),
          ),
    },
  ],
}
