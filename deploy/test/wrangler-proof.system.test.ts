import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { unstable_readConfig } from 'wrangler'
import { ensureWorker } from '../src/build-worker.ts'

/**
 * The Cloudflare verification profile (`wrangler.proof.jsonc`) as wrangler reads it and as `wrangler deploy --dry-run`
 * packages it: the isolated worker name, the single `THREADS` Durable Object on its first SQLite migration, its own
 * participant var and no credential var (the token is a secret), over the bundle the local workerd tests already run.
 *
 * A dry run resolves the real config, writes the real package and exits without an account, so it proves nothing gets
 * uploaded and no credential is in the tree. It is not edge proof: the live receipt is tracked in
 * plans/17-verification-debt.md.
 */

/** The secret the proof profile needs, and never a var: `wrangler secret put NOTRECODE_TOKEN --config wrangler.proof.jsonc`. */
const secretName = 'NOTRECODE_TOKEN'

/** One child process a test owns: both streams and the exit code, collected concurrently so neither pipe stalls it. */
const run = (options: { readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make('node', [...options.args], { cwd: options.cwd, env: options.env, extendEnv: true }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )

      return { stdout, stderr, exitCode }
    }),
  )

describe('Cloudflare verification profile: wrangler.proof.jsonc', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'packages the tested bundle as one SQLite-backed Durable Object with no credential var',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const deploy = yield* path.fromFileUrl(new URL('..', import.meta.url))
          const configPath = path.join(deploy, 'wrangler.proof.jsonc')
          // The bundle `wrangler.proof.jsonc` names, built by the same rule as the local run: any edit rebuilds it.
          const bundle = yield* ensureWorker({ minify: true })

          const proof = yield* Effect.sync(() => unstable_readConfig({ config: configPath }))
          const local = yield* Effect.sync(() => unstable_readConfig({ config: path.join(deploy, 'wrangler.jsonc') }))
          assert.strictEqual(proof.name, 'notrecode-threads-proof', 'the proof profile deploys under its own worker name')
          assert.strictEqual(proof.main, bundle.path, 'it serves the bundle the local workerd tests run')
          assert.strictEqual(proof.no_bundle, true, 'wrangler packages the prebuilt entry instead of bundling again')
          assert.strictEqual(proof.workers_dev, true, 'it is reachable on workers.dev, with no custom domain')
          assert.strictEqual(proof.compatibility_date, local.compatibility_date, 'same workerd compatibility date as the local config')
          assert.deepStrictEqual(proof.durable_objects?.bindings, [{ name: 'THREADS', class_name: 'ThreadsObject' }], 'one Durable Object binding')
          assert.deepStrictEqual(proof.migrations, [{ tag: 'v1', new_sqlite_classes: ['ThreadsObject'] }], 'its first migration creates that class on SQLite')
          assert.deepStrictEqual(
            proof.vars,
            { NOTRECODE_PARTICIPANT: 'cloudflare-proof', NOTRECODE_INSTALLATIONS: 'default,proof-primary,proof-isolation' },
            'its own participant, the installations the periodic proof reads, and no credential var',
          )

          const source = yield* fs.readFileString(configPath)
          assert.match(source, new RegExp(`wrangler secret put ${secretName}`, 'u'), 'the config names the secret it needs')
          assert.notMatch(source, /local-test/u, 'neither the local bearer nor the local participant is in the proof config')
          assert.notMatch(source, /NOTRECODE_PROBE/u, 'the kernel probe is not mounted on the proof profile')

          const outdir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-wrangler-proof-' })
          const deployed = yield* run({
            args: [path.join(deploy, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'deploy', '--config', configPath, '--dry-run', '--outdir', outdir],
            cwd: deploy,
            // Wrangler's own logs and telemetry stay in the scratch directory: the run leaves the checkout's home alone.
            env: { XDG_CONFIG_HOME: path.join(outdir, 'config'), WRANGLER_SEND_METRICS: 'false' },
          })
          assert.strictEqual(deployed.exitCode, 0, [deployed.stderr, deployed.stdout].filter(Boolean).join('\n'))
          const packaged = yield* fs.readFileString(path.join(outdir, 'worker.js'))
          assert.strictEqual(packaged, yield* fs.readFileString(bundle.path), 'the dry run emits the prebuilt entry, byte for byte')
          assert.notMatch(packaged, /["'](node|cloudflare):/u, 'the packaged entry imports nothing from node: or cloudflare:')
          assert.notMatch(deployed.stdout + deployed.stderr, new RegExp(`local-test|${secretName}="`, 'u'), 'nothing binds a credential')
        }),
      // One rolldown bundle of the Worker, then one wrangler process that reads the config and writes the package.
      60_000,
    )
  })
})
