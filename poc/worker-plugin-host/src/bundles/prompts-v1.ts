import { promptStashPlugin } from '@notrecode/prompt-stash'
import { pluginObject } from '../plugin-object.ts'
import { promptOperations, promptSteps } from '../prompts.ts'

/** The built-in prompt-stash plugin exactly as the product ships it. */
export const PluginObject = pluginObject({ plugins: [promptStashPlugin()], expose: promptOperations, migrations: promptSteps })
