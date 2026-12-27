import { annotationsPlugin } from '@notrecode/annotations'
import { pluginObject } from '../../plugin-object.ts'

export const PluginObject = pluginObject({ plugins: [annotationsPlugin()], expose: ['annotations.list', 'annotations.add'] })
