import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigExport, DiffGroup, ImportResult } from '@maocode/config/contracts'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { type CliResult, recordOutput, runCliIn, runMainIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

const decode = <A>(schema: Schema.Codec<A, unknown>, text: string) => Schema.decodeUnknownSync(Schema.fromJsonString(schema))(text)

describe('mao config', () => {
  live(
    'set, get with provenance, diff, search, export, import preview then apply, and edit: one recorded session',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const source = yield* scratch
        const target = yield* scratch
        const transcript: Array<string> = []
        const mao = (dirs: { readonly home: string; readonly project: string }, args: ReadonlyArray<string>, env?: Readonly<Record<string, string>>) =>
          Effect.gen(function* () {
            const result: CliResult = yield* runCliIn({ home: dirs.home, project: dirs.project, args, ...(env === undefined ? {} : { env }) })
            const rendered = result.failure === undefined ? result.output : `${result.output}error: ${result.failure.message}\nhint: ${result.failure.hint}\n`
            transcript.push(`$ mao ${args.map(arg => (arg.includes(' ') || arg.includes('"') ? `'${arg}'` : arg)).join(' ')}\n${rendered}`)
            return result
          })

        const set = yield* mao(source, ['config', 'set', 'server.port', '8080'])
        assert.isTrue(set.success, set.output)
        assert.include(set.stdout, 'server.port = 8080  [installation:')
        assert.include(set.stderr, 'rebinds to it now')
        yield* mao(source, ['config', 'set', 'server.tokens', '[{"token":"secret:CLI_TOKEN","participant":{"id":"me","kind":"human"}}]'])
        // The one-shot command cannot see whether a running `mao serve` applied the edit, so it must not claim it did: a
        // bundled plugin that failed to load left the previous plugin set serving while the message said "applies now".
        const poll = yield* mao(source, ['config', 'set', 'runs.pollIntervalMillis', '250'])
        assert.isTrue(poll.success, poll.output)
        assert.notInclude(poll.stderr, 'applies it now')
        assert.include(poll.stderr, 're-reads the config and applies it')
        yield* mao(source, ['config', 'set', 'plugins.load', 'once', '--scope', 'project'])

        const get = yield* mao(source, ['config', 'get', 'server.port'])
        assert.include(get.stdout, 'source   installation')
        assert.include(get.stdout, 'default  7340')

        const invalid = yield* mao(source, ['config', 'set', 'runs.pollIntervalMillis', '1'])
        assert.isFalse(invalid.success)
        assert.include(invalid.failure?.message, 'between 10 and 3600000')
        const refused = yield* mao(source, ['config', 'set', 'server.port', '1', '--scope', 'project'])
        assert.include(refused.failure?.message, 'cannot be set at the project scope')
        const typo = yield* mao(source, ['config', 'get', 'sever.port'])
        // Close neighbors only: `server.port` first, then the keys that merely contain the typo's last segment. A `portals.*`
        // or `carrier-lan.bindAddr` field is not what "sever.port" meant, so the list must not read as a suggestion.
        assert.include(typo.failure?.hint, 'Did you mean server.port, relay.portalRecordsPerSecond')

        const diff = yield* mao(source, ['config', 'diff'])
        assert.include(diff.stdout, '  server.port = 8080  [installation]  default 7340')
        // The project is not trusted, so its value is listed but does not load.
        assert.include(diff.stdout, '  plugins.load = watch  [default]  default watch  (project sets once, not loaded until `mao trust`)')
        const diffJson = yield* runCliIn({ home: source.home, project: source.project, args: ['config', 'diff', '--json'] })
        const groups = decode(Schema.Struct({ groups: Schema.Array(DiffGroup), count: Schema.Int }), diffJson.stdout)
        assert.strictEqual(groups.count, 4)

        const search = yield* mao(source, ['config', 'search', 'poll', '--modified'])
        assert.include(search.stdout, '* runs.pollIntervalMillis = 250  [installation]')

        const exportFile = path.join(source.root, 'maocode-config.json')
        const exported = yield* mao(source, ['config', 'export', '--out', exportFile])
        assert.include(exported.stderr, 'secrets are exported as references only: secret:CLI_TOKEN')
        const document = decode(ConfigExport, yield* fs.readFileString(exportFile))
        assert.deepStrictEqual(document.secrets, ['CLI_TOKEN'])
        const share = yield* runCliIn({ home: source.home, project: source.project, args: ['config', 'export', '--share', '--plugin', 'runs'] })
        assert.match(share.stdout.trim(), /^mao1\.[A-Za-z0-9_-]+$/u)

        const preview = yield* mao(target, ['config', 'import', exportFile])
        assert.include(preview.stdout, 'set    server.port = 8080  [installation]')
        assert.include(preview.stderr, 'missing secrets: MAOCODE_SECRET_CLI_TOKEN')
        assert.isFalse(yield* fs.exists(path.join(target.home, 'config.json')), 'a preview writes nothing')
        const unattended = yield* mao(target, ['config', 'import', exportFile, '--apply'])
        assert.include(unattended.failure?.hint, '--apply --yes')
        const applied = yield* mao(target, ['config', 'import', exportFile, '--apply', '--yes'])
        assert.isTrue(applied.success, applied.output)
        const appliedJson = yield* runCliIn({ home: target.home, project: target.project, args: ['config', 'import', share.stdout.trim(), '--json'] })
        assert.isTrue(decode(ImportResult, appliedJson.stdout).changes.every(change => change.action === 'unchanged'))
        const targetDiff = yield* runCliIn({ home: target.home, project: target.project, args: ['config', 'diff', '--json'] })
        assert.deepStrictEqual(
          decode(Schema.Struct({ groups: Schema.Array(DiffGroup), count: Schema.Int }), targetDiff.stdout).groups.map(group => [
            group.plugin,
            group.settings.map(setting => [setting.key, setting.value, setting.source]),
          ]),
          groups.groups.map(group => [group.plugin, group.settings.map(setting => [setting.key, setting.value, setting.source])]),
          'the imported installation and project match the exported ones',
        )

        // `config edit`: the editor changes the file; the edit is validated, then written. A broken edit writes nothing.
        const edited = yield* mao(target, ['config', 'edit'], { EDITOR: "perl -pi -e 's/8080/9090/'" })
        assert.include(edited.stdout, 'set    server.port = 9090  [installation]  was 8080')
        const broken = yield* mao(target, ['config', 'edit'], { EDITOR: 'perl -pi -e \'s/9090/"nine"/\'' })
        assert.isFalse(broken.success)
        assert.include(broken.failure?.message, 'Expected number')
        assert.notInclude(broken.failure?.message ?? '', '["server"]["port"]', 'the Schema path stays out of the sentence')
        const after = yield* runCliIn({ home: target.home, project: target.project, args: ['config', 'get', 'server.port', '--json'] })
        assert.include(after.stdout, '"value": 9090')

        yield* recordOutput({
          name: 'config-session',
          command: 'mao config … (one session: two installations, the second imports the first)',
          text: transcript.join('\n').replace(/\S*mao-config-[A-Za-z0-9]+/gu, '<tmp>/mao-config-XXXXXX'),
          replace: [
            [source.root, '<source>'],
            [target.root, '<target>'],
            [exportFile, '<source>/maocode-config.json'],
          ],
        })
      }),
    // Each of the ~20 commands boots a runtime (config, trust, SQLite) on a temp home; measured ~3 s together.
    20_000,
  )

  live('--json failures are one envelope on stderr with a stable code', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const result = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['config', 'set', 'server.port', 'eighty', '--json'] })
      assert.strictEqual(result.exitCode, 1)
      assert.strictEqual(result.stdout, '')
      assert.include(result.stderr, '"ok":false')
      assert.include(result.stderr, 'server.port')
    }),
  )
})
