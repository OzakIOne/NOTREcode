import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runChild, type ChildRun } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'

const root = new URL('../../../', import.meta.url)

/**
 * A plugin file a person dropped in that throws while it is imported: the plugin host keeps its previous generation and
 * logs why (`packages/runtime/src/profiles.ts`). That record is a diagnostic, never a result.
 */
const brokenPlugin = `throw new Error('boom from the broken plugin')\n`

/** What a plugin file that cannot be imported must never reach: stdout, where a command's result lives. */
const warningLine = 'plugin files were not loaded'

const readOperations = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String }))))
const readThreads = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(Schema.Unknown) })))

/** stdout as the JSON a reader (or `jq`) gets: a warning in there fails the run, and both streams say why. */
const decoded = <A>(read: (text: string) => Option.Option<A>, ran: ChildRun): A =>
  Option.getOrThrowWith(read(ran.stdout), () => new Error(`stdout is not the command's JSON:\n${ran.stdout}\nstderr was:\n${ran.stderr}`))

/**
 * The plugin-load warning belongs on stderr, and only there: a broken plugin file in the installation must not make a
 * `--json` command unparseable (plans/17 T5). The warning still names the recovery (`Fix the plugin file…`), so routing
 * it away from stdout never swallows it (golden rule 4).
 */
describe('a plugin file that throws on import', () => {
  it.live(
    'leaves every JSON result parseable: the plugin-load warning is a stderr diagnostic',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* path.fromFileUrl(root)
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-plugin-warning-' })
          const home = path.join(scratch, 'home')
          const work = path.join(scratch, 'project')
          yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
          yield* fs.makeDirectory(work)
          yield* fs.writeFileString(path.join(home, 'plugins', 'broken.plugin.ts'), brokenPlugin)
          // The source entry, not a bundle: this pins where the process writes each stream, not how it was built.
          const mao = (args: ReadonlyArray<string>) =>
            runChild({
              command: globalThis.process.execPath,
              args: [path.join(project, 'apps/cli/src/main.ts'), ...args],
              cwd: work,
              env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: work, NOTRECODE_SHARED_SERVER: 'off' },
            })

          // A read that boots no plugin host: no command may answer with a log line in front of its JSON.
          const listed = yield* mao(['ops', 'list', '--json'])
          assert.strictEqual(listed.exitCode, 0, listed.stderr)
          assert.includeMembers(
            decoded(readOperations, listed).map(operation => operation.id),
            ['threads.list', 'runs.start'],
          )
          assert.notInclude(listed.stdout, warningLine, 'the plugin-load warning reached stdout')

          // A command that does boot the plugin host, so the broken file is read: its result is JSON, and the warning
          // lands on stderr carrying what the file did and the recovery.
          const booted = yield* mao(['op', 'run', 'threads.list', '--json'])
          assert.strictEqual(booted.exitCode, 0, booted.stderr)
          decoded(readThreads, booted)
          assert.notInclude(booted.stdout, warningLine, 'the plugin-load warning reached stdout')
          assert.include(booted.stderr, warningLine, 'the warning was swallowed instead of sent to stderr')
          assert.include(booted.stderr, 'boom from the broken plugin', 'the warning does not name what the file did')
          assert.include(booted.stderr, 'Fix the plugin file', 'the warning carries no recovery')

          // `--quiet` drops human success output, never a diagnostic: stdout stays data, stderr keeps the warning.
          const quiet = yield* mao(['op', 'run', 'threads.list', '--json', '--quiet'])
          assert.strictEqual(quiet.exitCode, 0, quiet.stderr)
          decoded(readThreads, quiet)
          assert.include(quiet.stderr, warningLine, '--quiet swallowed the warning')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // Three boots of the CLI from source on a loaded machine.
    60_000,
  )
})
