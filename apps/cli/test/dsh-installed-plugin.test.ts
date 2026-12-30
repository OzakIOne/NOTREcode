import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { runCliIn } from '@notrecode/cli-testing'
import { scratch, type Scratch } from '@notrecode/cli-testing/scratch'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * A DSH plugin installed before the DSH loader was removed. The import keeps the manifest's `command` as the old loader
 * wrote it: an absolute path to a runner OUTSIDE the source folder (`<project>/old-loader/`), while `entry` is `dsh.json`. The runner works while the
 * install runs; the test deletes it afterwards, the state the next start must survive. `<home>/plugins` is never touched.
 */
const installedDshPlugin = (dirs: Scratch) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const examples = yield* Effect.orDie(path.fromFileUrl(new URL('../../../packages/language-host/examples/python/', import.meta.url)))
    const source = path.join(dirs.project, 'text-tools-source')
    const loader = path.join(dirs.project, 'old-loader')
    yield* fs.makeDirectory(source, { recursive: true })
    yield* fs.makeDirectory(loader, { recursive: true })
    for (const name of ['notrecode_plugin.py', 'text_tools.py']) {
      yield* fs.writeFileString(path.join(loader, name), yield* fs.readFileString(path.join(examples, name)))
    }
    const runner = path.join(loader, 'text_tools.py')
    const manifest = JSON.parse(yield* fs.readFileString(path.join(examples, 'notrecode.plugin.json')))
    // The shape a DSH import wrote: `entry` is a file inside the source; the command names the runner outside it and gets
    // the entry as its last argument (the runner reads no arguments, so it ignores it).
    yield* fs.writeFileString(path.join(source, 'dsh.json'), '{"id":"text-tools"}\n')
    yield* fs.writeFileString(
      path.join(source, 'notrecode.plugin.json'),
      `${JSON.stringify({ ...manifest, entry: 'dsh.json', command: ['python3', runner, 'dsh.json'] }, null, 2)}\n`,
    )
    const folder = path.join(dirs.home, 'dsh-compat', 'text-tools')
    yield* fs.makeDirectory(folder, { recursive: true })
    yield* fs.writeFileString(path.join(folder, 'dsh.json'), '{"id":"text-tools"}\n')

    return { source, folder, runner }
  })

describe('a DSH plugin installed before the loader was removed', () => {
  live(
    'the start succeeds, the plugin is listed as failed with its reason, and remove takes it away; the import folder stays',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { source, folder, runner } = yield* installedDshPlugin(dirs)
        const before = yield* fs.readFileString(path.join(folder, 'dsh.json'))
        const notre = (...args: Array<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        // Installed while the loader existed: the runner works now.
        const installed = yield* notre('plugins', 'install', source, '--grant', 'trusted', '--grant', 'operation:demo.name')
        assert.strictEqual(installed.exitCode, 0, `plugins install exited ${installed.exitCode}: ${JSON.stringify(installed.failure)}`)
        // The old loader's runner goes away after the install: the next start is the first with no runner for it.
        yield* fs.remove(runner)

        // The next start: a new process, the same home.
        const started = yield* notre('plugins', 'list')
        assert.isTrue(started.success, `the start goes on: ${started.output}`)
        assert.match(started.stdout, /text-tools[\s\S]*failed/u, `the plugin is listed as failed: ${started.stdout}`)

        // The status says it is not serving; the short history names the failure and points at `--json`, which holds the whole reason.
        const info = yield* notre('plugins', 'info', 'text-tools')
        assert.include(info.output, 'failed', `the status says failed: ${JSON.stringify(info.output)}`)
        assert.include(info.output, 'not serving', `the status says not serving: ${JSON.stringify(info.output)}`)
        const history = yield* notre('plugins', 'history')
        assert.include(history.output, 'plugin text-tools failed to set up', `the history names the failure: ${JSON.stringify(history.output)}`)
        assert.include(
          history.output,
          '`notre plugins history --json` has the whole reason',
          `the history points at the whole reason: ${JSON.stringify(history.output)}`,
        )

        // The whole reason: the newest rejected entry that names text-tools must name the missing runner by its file.
        const json = yield* notre('plugins', 'history', '--json')
        assert.strictEqual(json.exitCode, 0, `plugins history --json exited ${json.exitCode}: ${json.output}`)
        // SAFETY: `plugins history --json` prints the history list this test reads; the asserts below check each field it uses.
        const entries = JSON.parse(json.stdout) as ReadonlyArray<{
          readonly id: number
          readonly status: string
          readonly reason?: string
          readonly changed?: ReadonlyArray<string>
          readonly files: Record<string, string>
        }>
        const rejected = entries.filter(entry => entry.status === 'rejected' && JSON.stringify(entry).includes('text-tools')).sort((a, b) => b.id - a.id)
        assert.isAbove(rejected.length, 0, `a rejected entry names text-tools: ${JSON.stringify(entries)}`)
        const reason = rejected[0]?.reason ?? ''
        assert.include(reason, 'text_tools.py', `the newest rejected entry names the missing runner. Reason: ${reason}`)

        const removed = yield* notre('plugins', 'remove', 'text-tools', '--yes')
        assert.strictEqual(removed.exitCode, 0, removed.output)
        assert.notMatch((yield* notre('plugins', 'list')).stdout, /text-tools[\s\S]*failed/u, 'remove takes the plugin away')

        assert.strictEqual(yield* fs.readFileString(path.join(folder, 'dsh.json')), before, 'the import folder is untouched')
      }),
    // Four CLI boots on a fresh home: 60 s covers a loaded runner.
    60_000,
  )
})
