#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@maocode/host'
import { Config, Console, Effect, Layer, Schema, Stdio } from 'effect'
import { generateReleaseKey, signDist } from './sign.ts'

const usage = `node tooling/release-sign/main.ts <command>

  sign <dist>                   write <dist>/SHA256SUMS.sig, the Ed25519 signature over <dist>/SHA256SUMS
                                (the release workflow's step; the seed comes from NOTRECODE_RELEASE_SIGNING_KEY)
  keygen                        print a fresh release key: the seed goes into the repository's
                                secrets.NOTRECODE_RELEASE_SIGNING_KEY, the public half into
                                apps/cli/src/release-key.ts (a commit, reviewed like code)

Environment: NOTRECODE_RELEASE_SIGNING_KEY — base64 of the 32-byte Ed25519 seed. It is a secret: it is read from the
environment and never printed. Losing it means a new key, so the constant in apps/cli/src/release-key.ts moves with it.`

class ReleaseSignUsage extends Schema.TaggedError<ReleaseSignUsage>()('ReleaseSignUsage', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const seed = Config.String('NOTRECODE_RELEASE_SIGNING_KEY').pipe(Config.withDefault(''))

const program = Effect.gen(function* () {
  const args = (yield* (yield* Stdio.Stdio).args).filter(arg => arg !== '--')
  const [command, ...rest] = args
  switch (command) {
    case 'sign': {
      const dir = rest[0]
      if (dir === undefined) return yield* new ReleaseSignUsage({ message: 'missing dist directory', hint: usage })
      const key = yield* seed
      if (key === '')
        return yield* new ReleaseSignUsage({
          message: 'NOTRECODE_RELEASE_SIGNING_KEY is not set',
          hint: 'Export it (base64 of the 32-byte release seed) and run the step again; `keygen` prints a new one.',
        })
      const written = yield* signDist({ dir, seed: key })
      // The paths, never the key: what the release step logs is what it touched.
      yield* Console.log(JSON.stringify(written, null, 2))
      return
    }
    case 'keygen': {
      yield* Console.log(JSON.stringify(yield* generateReleaseKey(), null, 2))
      return
    }
    case undefined:
      return yield* new ReleaseSignUsage({ message: 'missing command', hint: usage })
    default:
      return yield* new ReleaseSignUsage({ message: `unknown command ${command}`, hint: usage })
  }
})

program.pipe(
  Effect.catchTag('ReleaseSignUsage', error =>
    Effect.gen(function* () {
      yield* Console.error(`${error.message}\n${error.hint}`)
      yield* (yield* Host).setExitCode(8)
    }),
  ),
  Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode)),
  NodeRuntime.runMain,
)
