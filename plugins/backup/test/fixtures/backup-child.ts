import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Kernel } from '@maocode/kernel'
import { ConfigProvider, Effect, Layer } from 'effect'
import { local } from '@maocode/runtime'
import { installationBackup, installationRestorePreview } from '../../src/backup-contracts.ts'

/**
 * Backs up one home, or previews a restore of that archive, and prints the report — for a test that runs it under a heap
 * cap. argv: `<backup|preview> <home> <archive> [target home]`.
 *
 * A home holding one 256 MB file is what a home of hundreds of MB looks like. The archive has to be written and read as
 * a stream: a version that holds the file, the tar or the archive in memory dies here as a heap out-of-memory exit
 * instead of a report.
 */
const [command, home, archive, target] = process.argv.slice(2)
const profile = { pluginLoad: 'off' as const }
const runtime = local(profile).pipe(
  Layer.provide(Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home ?? '' } })))),
)

/**
 * What this process holds: `booted` right before the operation and `rss` right after it. The difference is what the
 * archive costs — a streamed one is flat, a buffered one holds the file, the tar and the gzip output at once.
 */
const usage = () => ({ rss: process.memoryUsage.rss() })

const program = Effect.gen(function* () {
  const booted = process.memoryUsage.rss()
  const kernel = yield* Kernel
  if (command === 'preview') {
    const plan = yield* kernel.invoke(installationRestorePreview, { archive: archive ?? '', home: target ?? '' })
    return { command, fresh: plan.fresh, verified: plan.verified, files: plan.files, booted, ...usage() }
  }
  const written = yield* kernel.invoke(installationBackup, { out: archive ?? '' })
  return { command, bytes: written.bytes, sha256: written.sha256, files: written.files, database: written.database, booted, ...usage() }
})

// `runMain` turns the SIGTERM a timed-out test sends into an interruption, so the restore's scoped scratch directory is
// removed before the process exits instead of outliving it.
NodeRuntime.runMain(
  program.pipe(
    Effect.provide(runtime),
    Effect.flatMap(result => Effect.sync(() => process.stdout.write(JSON.stringify(result)))),
  ),
)
