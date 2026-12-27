import { agentMailPlugin } from '@notrecode/agent-mail'
import { pluginObject } from '../../plugin-object.ts'

export const PluginObject = pluginObject({ plugins: [agentMailPlugin()], expose: ['agents.mail'] })
