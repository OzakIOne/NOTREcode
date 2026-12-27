import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { promptStashPlugin } from '@notrecode/prompt-stash'
import { promptsSave } from '@notrecode/prompt-stash/contracts'
import { Effect } from 'effect'
import { pluginObject } from '../plugin-object.ts'
import { promptOperations, promptSteps } from '../prompts.ts'

/** The same plugin beside a second one that guards it: an update made of a contribution, not of an edit. */
const noDrafts = definePlugin({
  id: 'no-drafts',
  version: '1',
  operations: [],
  setup: Effect.succeed([
    contribute(promptsSave).admit({
      name: 'no-drafts',
      guard: input => Effect.succeed(input.text.startsWith('DRAFT') ? Verdict.deny('drafts are not saved') : Verdict.allow),
    }),
  ]),
})

export const PluginObject = pluginObject({ plugins: [promptStashPlugin(), noDrafts], expose: promptOperations, migrations: promptSteps })
