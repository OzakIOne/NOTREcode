import { draftsPlugin } from '@notrecode/drafts'
import { pluginObject } from '../../plugin-object.ts'

export const PluginObject = pluginObject({ plugins: [draftsPlugin], expose: ['drafts.list', 'drafts.create'] })
