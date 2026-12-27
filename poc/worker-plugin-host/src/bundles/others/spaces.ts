import { spacesPlugin } from '@notrecode/spaces'
import { pluginObject } from '../../plugin-object.ts'

export const PluginObject = pluginObject({ plugins: [spacesPlugin], expose: ['spaces.list', 'spaces.create'] })
