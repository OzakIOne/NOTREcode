import { notreuiPlugin } from '@notrecode/notreui'
import { pluginObject } from '../../plugin-object.ts'

export const PluginObject = pluginObject({ plugins: [notreuiPlugin()], expose: ['notreui.check', 'notreui.saved.list'] })
