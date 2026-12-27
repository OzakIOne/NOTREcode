import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema } from 'effect'
import { Toolchain } from '../../plugins/toolchain/src/toolchain.ts'
import { flakeDrift, pinDrift } from './check.ts'

/**
 * `node tooling/toolchain-pin/main.ts` (part of `pnpm run lint`): fails when the jj release CI installs
 * (`.github/workflows/ci.yml`) and the jj floor `Toolchain.requirements` holds disagree, in either direction, or
 * when the Nix shell (`tooling/nix/flake.nix`) gives other versions than the repository pins. No file here is generated
 * and none is this check's to edit: it names the file that has to move and the version to put there.
 */
class ToolchainPinDrift extends Schema.TaggedError<ToolchainPinDrift>()('ToolchainPinDrift', { message: Schema.String, hint: Schema.String }) {}

const workflowFile = '.github/workflows/ci.yml'
const flakeFile = 'tooling/nix/flake.nix'

const PackageManager = Schema.fromJsonString(Schema.Struct({ packageManager: Schema.String }))

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../..')
  const read = (file: string) => fs.readFileString(path.join(root, file))
  const { packageManager } = yield* Schema.decodeUnknownEffect(PackageManager)(yield* read('package.json'))
  const drift = [
    ...pinDrift({ workflow: yield* read(workflowFile), requirements: Toolchain.requirements }),
    ...flakeDrift({ flake: yield* read(flakeFile), nodeVersion: yield* read('.node-version'), packageManager, requirements: Toolchain.requirements }),
  ]
  if (drift.length === 0) return yield* Console.log(`toolchain: ${workflowFile} and ${flakeFile} give the versions this repository pins.`)
  for (const item of drift) yield* Console.error(`drift: ${item.problem}\n  fix: ${item.fix}`)
  return yield* new ToolchainPinDrift({
    message: `${drift.length} disagreement(s) between the tool versions ${workflowFile} or ${flakeFile} gives and the ones this repository pins.`,
    hint: 'Change the file each line names. Do not delete the pin.',
  })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
