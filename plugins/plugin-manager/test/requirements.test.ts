import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel'
import { pluginApiVersion } from '@notrecode/runtime'
import { DoctorReport } from '@notrecode/runtime-contracts/doctor'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { pluginsDisable, pluginsEnable, pluginsInfo, pluginsInstall, pluginsList, pluginsUpdate } from '../src/contracts.ts'
import { scratch, session, writeFixture, writeGreeter } from './harness.ts'

const registered = Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.operations, operations => operations.map(operation => operation.id)))
const readJson = (file: string) => Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => Effect.map(fs.readFileString(file), text => JSON.parse(text)))

// Each test boots a runtime (SQLite, built-ins, the plugin host) and imports plugin files from disk: seconds, not milliseconds.
const boots = 30_000

describe('plugin requirements', () => {
  it.live(
    'versions: a dependency outside its range or a newer plugin API is refused before anything is written',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const greeter = path.join(dirs.sources, 'greeter')
        const fan = path.join(dirs.sources, 'fan')
        yield* writeGreeter({ directory: greeter, version: '1.0.0' })
        yield* writeFixture({ directory: fan, id: 'fan', manifest: { requires: { plugins: [{ id: 'greeter', version: '^2.0.0' }] } } })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(pluginsInstall, { source: greeter, grant: ['trusted'] })

            const tooOld = yield* Effect.flip(kernel.invoke(pluginsInstall, { source: fan, grant: ['trusted'] }))
            assert.strictEqual(tooOld._tag, 'PluginRequirementsMissing')
            if (tooOld._tag !== 'PluginRequirementsMissing') return
            assert.deepStrictEqual(tooOld.missing, [
              {
                kind: 'plugin',
                id: 'greeter',
                wanted: '^2.0.0',
                found: '1.0.0',
                fix: 'update it: notre plugins update greeter (or install a version matching ^2.0.0)',
              },
            ])
            assert.notProperty((yield* readJson(path.join(dirs.home, 'plugins.lock.json'))).plugins, 'fan')
            assert.notInclude(yield* registered, 'fan.ping')

            // A newer greeter satisfies the range.
            yield* writeGreeter({ directory: greeter, version: '2.0.0' })
            yield* kernel.invoke(pluginsUpdate, { id: 'greeter' })
            yield* kernel.invoke(pluginsInstall, { source: fan, grant: ['trusted'] })
            assert.strictEqual(yield* kernel.invokeEncoded('fan.ping', {}), 'fan')
            assert.strictEqual((yield* kernel.invoke(pluginsInfo, { id: 'greeter' })).version, '2.0.0')

            // Updating greeter past what fan was written against is refused, and greeter keeps serving 2.0.0.
            yield* writeGreeter({ directory: greeter, version: '3.0.0' })
            const brokenFan = yield* Effect.flip(kernel.invoke(pluginsUpdate, { id: 'greeter' }))
            assert.strictEqual(brokenFan._tag, 'PluginRequirementsMissing')
            if (brokenFan._tag !== 'PluginRequirementsMissing') return
            assert.deepStrictEqual(brokenFan.missing, [
              { kind: 'plugin', id: 'fan', wanted: '^2.0.0', found: '3.0.0', fix: 'update fan first, or keep greeter at 2.0.0' },
            ])
            assert.strictEqual((yield* kernel.invoke(pluginsInfo, { id: 'greeter' })).version, '2.0.0')
            assert.strictEqual(yield* kernel.invokeEncoded('fan.ping', {}), 'fan')

            // The plugin API a plugin was written against.
            const future = path.join(dirs.sources, 'future')
            yield* writeFixture({ directory: future, id: 'future', manifest: { requires: { notrecode: '^99' } } })
            const tooNew = yield* Effect.flip(kernel.invoke(pluginsInstall, { source: future, grant: ['trusted'] }))
            assert.strictEqual(tooNew._tag, 'PluginRequirementsMissing')
            if (tooNew._tag !== 'PluginRequirementsMissing') return
            assert.deepStrictEqual(tooNew.missing, [
              {
                kind: 'runtime',
                id: 'notrecode',
                wanted: '^99',
                found: pluginApiVersion,
                fix: `update notrecode, or install a release of future written for plugin API ${pluginApiVersion}`,
              },
            ])
            const current = path.join(dirs.sources, 'current')
            yield* writeFixture({ directory: current, id: 'current', manifest: { requires: { notrecode: '^1' } } })
            yield* kernel.invoke(pluginsInstall, { source: current, grant: ['trusted'] })
            assert.strictEqual(yield* kernel.invokeEncoded('current.ping', {}), 'current')

            // The dependents check still sees a ranged requirement.
            const dependents = yield* Effect.flip(kernel.invoke(pluginsDisable, { id: 'greeter' }))
            assert.strictEqual(dependents._tag, 'PluginRequirementsMissing')
            assert.include(dependents.hint, 'notre plugins disable fan')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'resources: binaries, env vars and memory are checked at install and enable with one report',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const bin = path.join(dirs.root, 'bin')
        const greeter = path.join(dirs.sources, 'greeter')
        const tooling = path.join(dirs.sources, 'tooling')
        const huge = path.join(dirs.sources, 'huge')
        yield* writeGreeter({ directory: greeter })
        yield* writeFixture({
          directory: tooling,
          id: 'tooling',
          manifest: { requires: { resources: { binaries: ['notre-fake-tool'], env: ['NOTRE_FAKE_KEY'], memoryMb: 1 } }, placement: 'worker' },
        })
        yield* writeFixture({ directory: huge, id: 'huge', manifest: { requires: { resources: { memoryMb: 100_000_000 } } } })

        // Neither the binary nor the variable is there: one report with both, and no memory item (the machine has some).
        yield* session({
          home: dirs.home,
          env: { PATH: bin },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const missing = yield* Effect.flip(kernel.invoke(pluginsInstall, { source: tooling, grant: ['trusted'] }))
            assert.strictEqual(missing._tag, 'PluginRequirementsMissing')
            if (missing._tag !== 'PluginRequirementsMissing') return
            assert.deepStrictEqual(
              missing.missing.map(item => [item.kind, item.id, item.wanted, item.found]),
              [
                ['resource', 'binary:notre-fake-tool', 'on PATH', 'missing'],
                ['resource', 'env:NOTRE_FAKE_KEY', 'set', 'not set'],
              ],
            )
            assert.notInclude(
              missing.missing.map(item => item.id),
              'memory',
            )
            for (const item of missing.missing) assert.isAbove(item.fix.length, 0)
          }),
        })

        // With both present it installs, and the variable's value never reaches the output.
        yield* fs.makeDirectory(bin, { recursive: true })
        yield* fs.writeFileString(path.join(bin, 'notre-fake-tool'), '#!/bin/sh\nexit 0\n')
        yield* fs.chmod(path.join(bin, 'notre-fake-tool'), 0o755)
        yield* session({
          home: dirs.home,
          env: { PATH: bin, NOTRE_FAKE_KEY: 'sekrit-value' },
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const installed = yield* kernel.invoke(pluginsInstall, { source: tooling, grant: ['trusted'] })
            assert.notInclude(JSON.stringify(installed), 'sekrit-value')

            const info = yield* kernel.invoke(pluginsInfo, { id: 'tooling' })
            assert.strictEqual(info.placement, 'worker')
            assert.strictEqual(info.lock?.placement, 'worker')
            assert.isTrue(
              info.diagnostics.some(line => line.includes('placement worker') && line.includes('runs it local')),
              info.diagnostics.join('\n'),
            )
            const listed = yield* kernel.invoke(pluginsList, {})
            assert.strictEqual(listed.find(plugin => plugin.id === 'threads')?.placement, 'local')

            const hugeMissing = yield* Effect.flip(kernel.invoke(pluginsInstall, { source: huge, grant: ['trusted'] }))
            assert.strictEqual(hugeMissing._tag, 'PluginRequirementsMissing')
            if (hugeMissing._tag !== 'PluginRequirementsMissing') return
            assert.strictEqual(hugeMissing.missing.length, 1)
            const memory = hugeMissing.missing[0]
            assert.strictEqual(memory?.kind, 'resource')
            assert.strictEqual(memory?.id, 'memory')
            assert.strictEqual(memory?.wanted, '100000000 MB')
            assert.match(memory?.found ?? '', /^\d+ MB$/)

            // Disabled installs skip the checks; enabling runs them again.
            yield* kernel.invoke(pluginsInstall, { source: huge, grant: ['trusted'], enable: false })
            const stillHuge = yield* Effect.flip(kernel.invoke(pluginsEnable, { id: 'huge' }))
            assert.strictEqual(stillHuge._tag, 'PluginRequirementsMissing')
            if (stillHuge._tag !== 'PluginRequirementsMissing') return
            assert.deepStrictEqual(
              stillHuge.missing.map(item => [item.kind, item.id, item.wanted]),
              [['resource', 'memory', '100000000 MB']],
            )
            const disabledHuge = (yield* kernel.invoke(pluginsList, {})).find(plugin => plugin.id === 'huge')
            assert.strictEqual(disabledHuge?.status, 'disabled')
            assert.deepStrictEqual(disabledHuge?.missing, [])

            // A hand-edited config (no boot check, fast path) is only visible through the listing and the doctor finding.
            yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ plugins: { installed: { huge: { enabled: true } } } }))
            const report = Schema.decodeUnknownSync(DoctorReport)(yield* kernel.invokeEncoded('installation.doctor', {}))
            const pluginsFinding = report.findings.find(finding => finding.check === 'plugins')
            assert.strictEqual(pluginsFinding?.status, 'warn')
            assert.include(pluginsFinding?.summary ?? '', 'huge')
            assert.include(pluginsFinding?.hint ?? '', 'memory')
            assert.include(pluginsFinding?.hint ?? '', 'requires.resources.memoryMb')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
