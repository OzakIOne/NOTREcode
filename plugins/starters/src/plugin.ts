import { contribute, definePlugin, Kernel } from '@notrecode/kernel'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { startersList } from './contracts.ts'
import { deriveStarters } from './derive.ts'
import { readFacts } from './facts.ts'
import { startersSlot } from './ui-metadata.ts'

/**
 * Three starter tasks for an empty thread (VISION §2.14). The project comes from the installation (`runtime.info`): a
 * caller never names a path, so a paired client cannot use this read to list a directory it was not given. The tasks are
 * titles and prompts built from the project's README, package scripts, test files and open TODOs; nothing is read from
 * outside the project and nothing is sent.
 */

/** The one field of `runtime.info` this plugin reads. */
const RuntimeWhere = Schema.Struct({ project: Schema.NullOr(Schema.String) })
const decodeWhere = Schema.decodeUnknownOption(RuntimeWhere)

const registered = (operationId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(Effect.option(kernel.operation(operationId)), Option.isSome))

/** The project this installation runs for; null for a bare kernel, an installation without one, or a refused read. */
const projectOf = Effect.gen(function* () {
  if (!(yield* registered('runtime.info'))) return null
  const kernel = yield* Kernel
  const info = decodeWhere(yield* kernel.invokeEncoded('runtime.info', {}))

  return Option.isNone(info) ? null : info.value.project
  // A runtime that refuses the read answers "no project": the empty page then draws nothing, which is what a projectless
  // installation looks like anyway. A project directory that is missing still fails, in readFacts.
}).pipe(Effect.orElseSucceed(() => null))

export interface StartersDependencies {
  /** Where the project is; default: `runtime.info` per call. A test passes its own directory. */
  readonly project?: Effect.Effect<string | null, never, Kernel>
}

export const startersPlugin = (dependencies: StartersDependencies = {}) =>
  definePlugin({
    id: 'starters',
    version: '0.1.0',
    operations: [startersList],
    setup: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path

      const project = dependencies.project ?? projectOf
      return [
        contribute(startersList).impl({
          name: 'project',
          run: () =>
            Effect.gen(function* () {
              const root = yield* project
              if (root === null) return { project: null, tasks: [], unreadable: 0 }
              const facts = yield* readFacts({ fs, path, root })

              return { project: root, tasks: deriveStarters(facts), unreadable: facts.unreadable }
            }),
        }),
        contributeUi({ plugin: 'starters', entries: [startersSlot] }),
      ]
    }),
  })
