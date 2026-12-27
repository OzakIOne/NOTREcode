import { whiteboardPlugin } from '@notrecode/whiteboard'
import { pluginObject } from '../../plugin-object.ts'

export const PluginObject = pluginObject({ plugins: [whiteboardPlugin()], expose: ['whiteboard.list', 'whiteboard.create'] })
