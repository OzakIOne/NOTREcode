import * as NodeServices from '@effect/platform-node/NodeServices'
import { ConfigProvider, Effect, FileSystem, Layer, Path, type Schema } from 'effect'

/**
 * A fresh installation home and project directory for one test: what a person's own machine holds, and nothing of this
 * checkout. `installationFile` is where the runtime reads and writes the installation document.
 */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-texts-' })
  const home = path.join(root, 'home')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(project, { recursive: true })

  const writeJson = (file: string, value: Schema.Json) =>
    Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFileString(file, JSON.stringify(value)))

  return { home, project, installationFile: path.join(home, 'config.json'), projectFile: path.join(project, '.notrecode', 'config.json'), writeJson }
})

/** The environment the runtime sees: the scratch home and project, and no shared server to reach. */
export const environment = (variables: Record<string, string>) =>
  Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: variables })))

export const platform = NodeServices.layer
