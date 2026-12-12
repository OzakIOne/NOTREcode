import * as NodeServices from '@effect/platform-node/NodeServices'
import { activityList } from '@maocode/activity/contracts'
import { assert, describe, it } from '@effect/vitest'
import { CommandSpec } from 'effect/cli'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Schema, type Scope, Stdio, Stream } from 'effect'
import { cliTree } from '../src/cli.ts'
import { exposedManifest } from '../src/exposed/manifest.ts'
import { exposedPlan } from '../src/exposed/plan.ts'
import { bufferedOutput } from '../src/output.ts'
import { withCliRuntime } from '../src/runtime.ts'
import { recordOutput, runCliIn, scratch, type Scratch } from './harness.ts'

/**
 * `mao activity` on a scratch installation that loads one plugin file: the timeline shows that plugin generation
 * through the `plugin` kind the runtime contributes, and `--json` decodes to the operation's own output. Only the
 * `plugin` kind is requested, so the recording does not depend on the owners other chunks add. Recorded under
 * `apps/cli/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

/** A plugin file that loads without touching any capability: enough for the plugin host to record a generation. */
const plugin = `import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'

export default definePlugin({ id: 'timekeeper', version: '1.0.0', setup: Effect.succeed([]) })
`

const idPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu
const manifestPattern = /\b[0-9a-f]{64}\b/gu

/** Ids, content addresses, epochs and the scratch paths become placeholders, so two runs of a recording diff cleanly. */
const placeholders = (text: string, dirs: Scratch): ReadonlyArray<readonly [string, string]> => [
  [dirs.home, '<home>'],
  [dirs.project, '<project>'],
  ...[...new Set([...text.matchAll(idPattern)].map(match => match[0]))].map((id, index): readonly [string, string] => [id, `<id${index + 1}>`]),
  ...[...new Set([...text.matchAll(manifestPattern)].map(match => match[0]))].map((hash, index): readonly [string, string] => [hash, `<manifest${index + 1}>`]),
]

const session = () => {
  const lines: Array<string> = []
  return {
    lines,
    run: (options: { readonly home: string; readonly project: string; readonly args: ReadonlyArray<string> }) =>
      Effect.gen(function* () {
        const result = yield* runCliIn(options)
        const body = [result.stdout.trimEnd(), result.stderr.trimEnd()].filter(part => part !== '').join('\n')
        const rendered = result.failure === undefined ? body : `${body}\nerror: ${result.failure.message}\nhint: ${result.failure.hint}\n`
        lines.push(`$ mao ${options.args.map(arg => (arg.includes(' ') ? `'${arg}'` : arg)).join(' ')}\n${rendered.trimEnd()}`)
        return result
      }),
    text: () => lines.join('\n\n').replace(/\b1[6-9]\d{11}\b/gu, '<ms>'),
  }
}

describe('mao activity', () => {
  live(
    'lists a plugin generation as one timeline row and answers decodable JSON',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        // Inside the package, so the plugin file's bare imports resolve from this package's node_modules.
        const home = path.join(import.meta.dirname, '..', '.runtime', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(home, { recursive: true })))
        yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
        yield* fs.writeFileString(path.join(home, 'plugins', 'timekeeper.plugin.ts'), plugin)

        const transcript = session()
        const at = (args: ReadonlyArray<string>) => transcript.run({ home, project: dirs.project, args })

        const timeline = yield* at(['activity', '--since', '2h', '--kinds', 'plugin'])
        assert.isTrue(timeline.success, timeline.output)
        // The row carries the whole answer: what happened, when, and the command that digs in (no `→` line of its own,
        // and no level for a row that is not warning or worse).
        assert.include(timeline.output, 'next: mao plugins history')
        assert.match(timeline.output, /plugin\s+timekeeper active/u)
        assert.notInclude(timeline.output, 'info', 'an info row says nothing about its level')
        assert.notInclude(timeline.output, 'No activity in this window.')

        const encoded = yield* at(['activity', '--since', '2h', '--kinds', 'plugin', '--json'])
        assert.isTrue(encoded.success, encoded.output)
        const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(activityList.output))(encoded.stdout)
        assert.lengthOf(decoded.entries, 1, 'the first load records one generation; a reload of the same files adds nothing')
        assert.deepInclude(decoded.kinds, { kind: 'plugin', state: 'ok', count: 1, message: null })
        for (const entry of decoded.entries) {
          assert.strictEqual(entry.kind, 'plugin')
          assert.strictEqual(entry.inspect, 'mao plugins history')
          assert.match(entry.id, /^plugin:\d+$/u)
        }
        // The row names the plugin that loaded, not the content address of its files (QA 2026-11-26, B17).
        assert.strictEqual(decoded.entries[0]?.title, 'timekeeper active')

        transcript.lines.length = 0
        const recorded = yield* at(['activity', '--since', '2h', '--kinds', 'plugin'])
        assert.isTrue(recorded.success, recorded.output)
        const text = [recorded.stdout.trimEnd(), recorded.stderr.trimEnd()].filter(part => part !== '').join('\n')
        yield* recordOutput({
          name: 'activity',
          command: 'mao activity --since 2h --kinds plugin',
          text,
          replace: placeholders(text, dirs),
        })
      }),
    // Two CLI boots, each loading the runtime and its plugin host.
    60_000,
  )
})

/**
 * Every `→` line the timeline prints is a command a person can paste. The adapters name it, so the check runs over their
 * sources and parses each `mao …` against the real command tree: `mao runs inspect <id>` was a dead end (unknown
 * subcommand, QA 2026-11-26, B17).
 */
const adapterSources = [
  'plugins/runs/src/activity.ts',
  'plugins/observability/src/activity.ts',
  'plugins/triggers/src/activity.ts',
  'plugins/server-clients/src/activity.ts',
  'packages/runtime/src/activity-builtin.ts',
  'plugins/activity/src/plugin.ts',
  'plugins/activity/src/contracts.ts',
]

/** The words right after each `mao` in the source, up to the first word that cannot be a command word. */
const commandWords = (text: string): ReadonlyArray<ReadonlyArray<string>> =>
  [...text.matchAll(/mao ((?:[a-z0-9-]+ ?)+)/gu)]
    .map(match =>
      (match[1] ?? '')
        .trim()
        .split(' ')
        .filter(word => word.length > 0),
    )
    .filter(words => words.length > 0)

describe('every command an activity row suggests exists', () => {
  live(
    'each `mao …` in the activity adapters parses against the real command tree',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const environment = ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: { HOME: dirs.home, NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project, NOTRECODE_SHARED_SERVER: 'off' },
          }),
        )
        const output = yield* bufferedOutput
        // `mao --help` prints the hand-written tree and never boots, so a fresh home has no cached manifest and its
        // generated verbs (`mao runs show`) are missing. Boot the runtime as `mao` does when the manifest is stale, then
        // read back the manifest it wrote: the generated half of the tree is the one a reader gets.
        yield* withCliRuntime(({ kernel }) => exposedManifest.write(kernel)).pipe(
          Effect.provide(Layer.mergeAll(environment, output.layer, Stdio.layerTest({ stdin: Stream.empty }))),
          Effect.scoped,
        )
        const operations = yield* exposedManifest.load({ mode: 'cached', boot: () => Effect.succeed([]) }).pipe(Effect.provide(environment))
        assert.isAbove(operations.length, 0, 'the boot wrote the cached manifest `mao --help` reads')
        const tree = cliTree.make({ commands: exposedPlan.commands({ operations }) })

        const repository = path.resolve(import.meta.dirname, '..', '..', '..')
        let checked = 0
        for (const file of adapterSources) {
          const source = yield* fs.readFileString(path.join(repository, file))
          for (const words of commandWords(source)) {
            // Walk the words while they are real command words; a leaf command takes the rest as arguments (`<id>`, flags).
            let resolved: ReturnType<typeof CommandSpec.resolve> = CommandSpec.resolve(tree, ['mao'])
            let depth = 0
            for (const index of words.keys()) {
              const next = CommandSpec.resolve(tree, ['mao', ...words.slice(0, index + 1)])
              if (Option.isNone(next)) break
              resolved = next
              depth = index + 1
            }
            assert.isTrue(Option.isSome(resolved), `${file}: "\`mao ${words.join(' ')}\`" is not a command`)
            if (depth === 0) continue
            const command = Option.getOrThrow(resolved)
            const cut = words.slice(depth).filter(word => !word.startsWith('-'))
            // A bare group prints its help (golden rule 11); a word that is not one of its subcommands is the dead end.
            if (command.subcommands.length > 0 && cut.length > 0)
              assert.fail(
                `${file}: "\`mao ${words.join(' ')}\`" stops at the group \`mao ${words.slice(0, depth).join(' ')}\`; no subcommand \`${cut[0] ?? ''}\``,
              )
            checked += 1
          }
        }
        assert.isAbove(checked, 5, 'the adapters name the command each row digs in with')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    // One full runtime boot (for the cached manifest) plus reading seven sources.
    60_000,
  )
})
