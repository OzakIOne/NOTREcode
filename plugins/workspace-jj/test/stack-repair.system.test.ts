import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, type KernelShape, makeKernel } from '@maocode/kernel'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { toolsCorePlugin } from '@maocode/tools-core'
import { ConfigProvider, Effect, FileSystem, Path, Schema } from 'effect'
import { workspacesCreate, workspacesSnapshot, workspacesStack } from '../src/contracts.ts'
import { workspaceJjPlugin } from '../src/index.ts'
import { initRepo, services } from './harness.ts'

/** JJ has no identity on a fresh machine: the children get one explicitly instead of touching the user's config. */
const environment = {
  JJ_USER: 'Maocode Test',
  JJ_EMAIL: 'test@maocode.local',
  GIT_AUTHOR_NAME: 'Maocode Test',
  GIT_AUTHOR_EMAIL: 'test@maocode.local',
  GIT_COMMITTER_NAME: 'Maocode Test',
  GIT_COMMITTER_EMAIL: 'test@maocode.local',
  GIT_ALLOW_PROTOCOL: 'file',
}

/** `NOTRECODE_STACK_REPAIR_ROOT`: the one trusted checkout whose regeneration may repair a stack conflict. */
const repairRootEnv = 'NOTRECODE_STACK_REPAIR_ROOT'

/** The fixture project's only generated file. */
const generatedOutput = 'out/greeting.gen.ts'

/**
 * The fixture checkout's `tooling/regen/main.ts`: one generator with the surface the real tool has (`--only`, `--check`,
 * `--no-cache`, `--root`). It reads both source files and writes one `.gen.ts`, so a merged candidate regenerates from
 * both clean edits. A `b` value carrying `SMUGGLE` also writes a second, unregistered file: the case a repair must
 * refuse.
 */
const regenMain = String.raw`import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'

const registry = [{ name: 'greeting', paths: ['${generatedOutput}'] }]
const usage = 'node tooling/regen/main.ts [--check] [--only <file|generator>]... [--root <dir>] [--no-cache]'

const parse = args => {
  let check = false
  let root
  const only = []
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]
    if (flag === '--check') check = true
    else if (flag === '--no-cache') continue
    else if (flag === '--only') only.push(args[++index])
    else if (flag === '--root') root = args[++index]
    else return { error: 'unknown argument ' + String(flag) }
  }
  return { check, root, only }
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = parse(process.argv.slice(2))
  if (args.error !== undefined) return yield* Effect.fail(new Error(args.error + '\n' + usage))
  const root = path.resolve(args.root ?? path.resolve(import.meta.dirname, '..', '..'))
  const unknown = args.only.filter(value => !registry.some(entry => entry.name === value || entry.paths.includes(value)))
  if (unknown.length > 0) return yield* Effect.fail(new Error('--only names no generated file or generator: ' + unknown.join(', ') + '\n' + usage))
  const entries = args.only.length === 0 ? registry : registry.filter(entry => args.only.some(value => entry.name === value || entry.paths.includes(value)))
  const value = text => {
    const match = / = '([^']*)'/u.exec(text)
    return match === null ? '' : match[1]
  }
  const a = value(yield* fs.readFileString(path.join(root, 'src/a.ts')))
  const b = value(yield* fs.readFileString(path.join(root, 'src/b.ts')))
  const expected = "export const greeting = 'a:" + a + " b:" + b + "'\n"
  for (const entry of entries) {
    const target = path.join(root, entry.paths[0])
    if (args.check) {
      const current = (yield* fs.exists(target)) ? yield* fs.readFileString(target) : ''
      if (current !== expected) return yield* Effect.fail(new Error('stale: ' + entry.paths[0]))
      yield* Effect.log(entry.name + ': current')
    } else {
      yield* fs.writeFileString(target, expected)
      if (b.includes('SMUGGLE')) yield* fs.writeFileString(path.join(root, 'src/unowned.ts'), 'not mine\n')
      yield* Effect.log(entry.name + ': updated ' + entry.paths[0])
    }
  }
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
`

/** The table both append-only units extend. */
const workTable = ['# Working plans', '', '| #   | Work       | State  |', '| --- | ---------- | ------ |', '| 1   | Base row   | landed |', ''].join('\n')
const alphaRow = '| 100 | Alpha work | landed |'
const betaRow = '| 101 | Beta work  | landed |'

/** The bytes a generator writes for two source values, so a test states exactly what it expects. */
const greetingOf = (a: string, b: string) => `export const greeting = 'a:${a} b:${b}'\n`

/**
 * The fixture checkout: a jj project whose only generated file is `out/greeting.gen.ts`, written by its own
 * `tooling/regen/main.ts` from `src/a.ts` and `src/b.ts`. `node_modules` links to this repository's, so the fixture
 * generator runs under the same Effect a real checkout's would.
 */
const fixtureProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const checkout = path.resolve(yield* path.fromFileUrl(new URL('../../../', import.meta.url)))
  const { root, jj } = yield* initRepo
  const write = (file: string, text: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), text)
    })
  yield* write('plans/work/README.md', workTable)
  yield* write('src/a.ts', "export const a = 'base'\n")
  yield* write('src/b.ts', "export const b = 'base'\n")
  yield* write(generatedOutput, greetingOf('base', 'base'))
  yield* write('tooling/regen/main.ts', regenMain)
  yield* write('.gitignore', 'node_modules\n')
  yield* fs.symlink(path.join(checkout, 'node_modules'), path.join(root, 'node_modules'))
  // The fixture files belong to the base commit; the working copy starts empty on top of it.
  yield* jj.text(['bookmark', 'set', 'main', '-r', '@'], { cwd: root })
  yield* jj.text(['new'], { cwd: root })
  return { root, jj }
})

/** The absolute path of an installed binary, found on `PATH` without spawning a shell. */
const executable = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const directory of (globalThis.process.env.PATH ?? '').split(':')) {
      if (directory.length === 0) continue
      const candidate = path.join(directory, name)
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
    }
    return yield* Effect.die(new Error(`${name} is not installed on PATH`))
  }).pipe(Effect.provide(NodeServices.layer))

/** The part of a runtime's `trust.status` answer this repair reads. */
const TrustReport = Schema.Struct({ project: Schema.String, status: Schema.Literals(['trusted', 'untrusted', 'changed']) })

class TrustUnreadable extends Schema.TaggedError<TrustUnreadable>()('TrustUnreadable', { reason: Schema.String }) {}

const trustStatus = defineOperation({
  id: 'trust.status',
  kind: 'query',
  description: 'Whether a project directory is trusted; the fixture the stack repair tests drive.',
  input: Schema.Struct({ project: Schema.optionalKey(Schema.String) }),
  output: TrustReport,
  error: TrustUnreadable,
})

/** The `trust.status` peer: one verdict, or a store no one can read when `status` is `undefined`. */
const trustPeer = (status: (typeof TrustReport.Type)['status'] | undefined) =>
  definePlugin({
    id: 'stack-repair-trust-peer',
    version: '0.0.0',
    operations: [trustStatus],
    setup: Effect.succeed([
      contribute(trustStatus).impl({
        name: 'fixture',
        run: input =>
          status === undefined
            ? Effect.fail(new TrustUnreadable({ reason: 'the trust store is unreadable' }))
            : Effect.succeed({ project: input.project ?? '', status }),
      }),
    ]),
  })

/** A kernel with thread workspaces and whatever trust verdict the scenario needs. */
const stackKernel = (status: (typeof TrustReport.Type)['status'] | undefined) =>
  Effect.gen(function* () {
    const jj = yield* executable('jj')
    const git = yield* executable('git')
    return yield* makeKernel([
      workspaceJjPlugin({ command: jj, git: { command: git }, environment }),
      toolsCorePlugin(),
      ...(status === undefined ? [] : [trustPeer(status)]),
    ])
  })

/** The provider naming the one trusted checkout; `undefined` leaves the repair off, which is the default. */
const repairRoot = (root: string | undefined) => ConfigProvider.layer(ConfigProvider.fromEnv({ env: root === undefined ? {} : { [repairRootEnv]: root } }))

/** One unit: a thread with a workspace, the files it changes, and the snapshot that makes its revision. */
interface Unit {
  readonly thread: string
  readonly files: Readonly<Record<string, string>>
}

/** Creates each unit's workspace, writes its files and snapshots its revision. */
const unitsOf = (kernel: KernelShape, project: string, units: ReadonlyArray<Unit>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const unit of units) {
      const workspace = yield* kernel.invoke(workspacesCreate, { thread: unit.thread, project })
      for (const [file, text] of Object.entries(unit.files)) {
        yield* fs.makeDirectory(path.dirname(path.join(workspace.path, file)), { recursive: true })
        yield* fs.writeFileString(path.join(workspace.path, file), text)
      }
      yield* kernel.invoke(workspacesSnapshot, { thread: unit.thread, message: unit.thread })
    }
    return units.map(unit => unit.thread)
  })

describe.concurrent('workspaces.stack conflict repair', () => {
  it.live(
    'repairs generated and append conflicts without touching mixed edits',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { root, jj } = yield* fixtureProject
        const kernel = yield* stackKernel('trusted')
        const threads = yield* unitsOf(kernel, root, [
          { thread: 'alpha', files: { 'plans/work/README.md': `${workTable}${alphaRow}\n` } },
          { thread: 'beta', files: { 'plans/work/README.md': `${workTable}${betaRow}\n` } },
          { thread: 'one', files: { 'src/a.ts': "export const a = 'one'\n", [generatedOutput]: greetingOf('one', 'base') } },
          { thread: 'two', files: { 'src/b.ts': "export const b = 'two'\n", [generatedOutput]: greetingOf('base', 'two') } },
        ])
        const base = yield* jj.text(['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], { cwd: root })
        const stacked = yield* kernel
          .invoke(workspacesStack, { bookmark: 'stack/rr7', units: threads.map(thread => ({ thread })) })
          .pipe(Effect.provide(repairRoot(root)))
        assert.deepStrictEqual(
          stacked.units.map(unit => [unit.thread, unit.conflicts.length]),
          [
            ['alpha', 0],
            ['beta', 0],
            ['one', 0],
            ['two', 0],
          ],
          'both repair-eligible units stack',
        )
        assert.notStrictEqual(stacked.topCommit, base, 'the stack holds every unit')
        const readme = yield* jj.text(['file', 'show', '-r', stacked.topCommit, 'plans/work/README.md'], { cwd: root })
        assert.include(readme, alphaRow, 'the first appended row survives')
        assert.include(readme, betaRow, 'the independently appended row is merged in, not dropped')
        assert.include(readme, '| 1   | Base row   | landed |', 'the rows both sides started from are untouched')
        assert.strictEqual(readme.split('\n').filter(line => line.trim().startsWith('| 10')).length, 2, 'each appended row appears once')
        const bytes = yield* jj.text(['file', 'show', '-r', stacked.topCommit, generatedOutput], { cwd: root })
        assert.strictEqual(bytes.trim(), greetingOf('one', 'two').trim(), 'the generated file is regenerated from both clean source edits')
        // The repair ran in one scratch workspace and dropped it: no workspace, no conflicted revision, no stray file.
        const workspaces = yield* jj.text(['workspace', 'list', '-T', 'name ++ "\n"'], { cwd: root })
        assert.deepStrictEqual(
          workspaces
            .split('\n')
            .map(line => line.trim())
            .filter(line => line !== ''),
          ['default', 'thread-alpha', 'thread-beta', 'thread-one', 'thread-two'],
        )
        const conflicted = yield* jj.text(['log', '--no-graph', '-r', 'conflicts() & (main..stack/rr7)', '-T', 'change_id'], { cwd: root })
        assert.strictEqual(conflicted.trim(), '', 'the stacked range holds no conflict')
        assert.isFalse(yield* fs.exists(path.join(root, 'src/unowned.ts')), 'no repair wrote outside its allowed paths')
      }).pipe(Effect.provide(services)),
    300_000,
  )

  it.live(
    'refuses a defect, an edited base row, absent trust and an unowned generator write, keeping the base pinned',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const cases: ReadonlyArray<{
          readonly name: string
          readonly trust: (typeof TrustReport.Type)['status'] | undefined
          /** The unit that stacks first: it gives the refusal case something to conflict with. */
          readonly lead: Readonly<Record<string, string>>
          /** The unit whose repair must be refused. */
          readonly second: Readonly<Record<string, string>>
        }> = [
          {
            name: 'a conflict the repair does not own',
            trust: 'trusted',
            lead: { 'src/a.ts': "export const a = 'one'\n" },
            second: { 'src/a.ts': "export const a = 'two'\n" },
          },
          {
            name: 'an edited base row',
            trust: 'trusted',
            lead: { 'plans/work/README.md': `${workTable}${alphaRow}\n` },
            second: { 'plans/work/README.md': workTable.replace('| 1   | Base row   | landed |', '| 1   | Rewritten  | landed |') },
          },
          {
            name: 'absent trust',
            trust: undefined,
            lead: { 'plans/work/README.md': `${workTable}${alphaRow}\n` },
            second: { 'plans/work/README.md': `${workTable}${betaRow}\n` },
          },
          {
            name: 'an untrusted project',
            trust: 'untrusted',
            lead: { 'plans/work/README.md': `${workTable}${alphaRow}\n` },
            second: { 'plans/work/README.md': `${workTable}${betaRow}\n` },
          },
          {
            name: 'a generator changing an unowned file',
            trust: 'trusted',
            lead: { 'src/a.ts': "export const a = 'one'\n", [generatedOutput]: greetingOf('one', 'base') },
            second: { 'src/b.ts': "export const b = 'SMUGGLE'\n", [generatedOutput]: greetingOf('base', 'SMUGGLE') },
          },
        ]
        for (const [index, scenario] of cases.entries()) {
          const slug = `case-${index}`
          const { root, jj } = yield* fixtureProject
          const kernel = yield* stackKernel(scenario.trust)
          const base = yield* jj.text(['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], { cwd: root })
          yield* unitsOf(kernel, root, [{ thread: `${slug}-lead`, files: scenario.lead }])
          yield* unitsOf(kernel, root, [{ thread: `${slug}-second`, files: scenario.second }])
          const stacked = yield* kernel
            .invoke(workspacesStack, {
              bookmark: 'stack/rr7-refused',
              units: [{ thread: `${slug}-lead` }, { thread: `${slug}-second` }],
            })
            .pipe(Effect.provide(repairRoot(root)))
          assert.deepStrictEqual(
            stacked.units.map(unit => [unit.conflicts.length > 0, unit.upToDate]),
            [
              [false, false],
              [true, false],
            ],
            `${scenario.name}: the second unit parks`,
          )
          assert.strictEqual(
            yield* jj.text(['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], { cwd: root }),
            base,
            `${scenario.name}: the base stays pinned`,
          )
          assert.isFalse(yield* fs.exists(path.join(root, 'src/unowned.ts')), `${scenario.name}: nothing was written outside the allowed paths`)
          const workspaces = yield* jj.text(['workspace', 'list', '-T', 'name ++ "\n"'], { cwd: root })
          assert.deepStrictEqual(
            workspaces
              .split('\n')
              .map(line => line.trim())
              .filter(line => line !== '')
              .filter(name => !name.startsWith('thread-')),
            ['default'],
            `${scenario.name}: the scratch workspace is gone`,
          )
        }
      }).pipe(Effect.provide(services)),
    300_000,
  )
})
