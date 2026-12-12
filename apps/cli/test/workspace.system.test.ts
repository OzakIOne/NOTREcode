import { makeKernelWithBus } from '@maocode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin, agentRun, agentsGet } from '@maocode/agent-loop'
import { ModelsConfig, modelsPlugin, scriptedModels } from '@maocode/models'
import { runsPlugin } from '@maocode/runs'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { threadsPlugin } from '@maocode/threads'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { workspaceJjPlugin } from '@maocode/workspace-jj'
import { workspacesGet } from '@maocode/workspace-jj/contracts'
import { Effect, FileSystem, Layer, Path, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { recordOutput, runCliIn, scratch } from './harness.ts'

const jjEnvironment = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }

const parse = <A>(text: string): A => JSON.parse(text)

/** Runs `jj` in a directory; the child inherits PATH so the test uses the installed `jj`. */
const jj = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(ChildProcess.make('jj', [...args], { cwd, env: jjEnvironment, extendEnv: true }))
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        if (exitCode !== 0) return yield* Effect.fail(new Error(`jj ${args.join(' ')} failed in ${cwd}: ${stderr}`))
        return stdout
      }),
    )
  })

/** A real JJ repository with a `main` bookmark on its base revision and an empty working copy on top. */
const initRepo = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(root, { recursive: true })
    yield* jj(['git', 'init'], root)
    yield* fs.writeFileString(path.join(root, 'notes.txt'), 'hello world\n')
    yield* jj(['describe', '-m', 'base'], root)
    yield* jj(['bookmark', 'create', 'main', '-r', '@'], root)
    yield* jj(['new'], root)
    return { notes: path.join(root, 'notes.txt') }
  })

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

describe.concurrent('automatic thread workspaces', () => {
  live(
    'threads.create provisions the workspace and the agent edits inside it, not the project root',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* initRepo(dirs.project)
        const turns = [{ toolCalls: [{ name: 'fs_write', params: { path: 'inside.txt', content: 'thread work\n' } }] }, { text: ['Done.'] }]
        // One layer for the whole test: a layer scoped to `makeKernel` would close the SQLite connection when it returns.
        const services = Layer.mergeAll(
          NodeServices.layer,
          SqlitePlatform.node({ filename: `${dirs.root}/kernel.db` }),
          Workspace.layer(dirs.project),
          ShellJobs.layer,
          Layer.succeed(ModelsConfig, {}),
        )
        const scenario = Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const kernel = yield* makeKernelWithBus([
            runsPlugin(),
            threadsPlugin,
            workspaceJjPlugin({ environment: jjEnvironment, autoWorkspace: { projectRoot: dirs.project } }),
            toolsCorePlugin(),
            modelsPlugin({ usage: false }),
            scriptedModels({ turns }),
            agentLoopPlugin({ defaultModel: 'scripted/default' }),
          ])

          const thread = yield* kernel.invoke(threadsCreate, { title: 'auto workspace' })
          const workspace = yield* kernel.invoke(workspacesGet, { thread: thread.id })
          assert.isTrue(yield* fs.exists(workspace.path), 'the thread workspace exists right after threads.create')
          assert.strictEqual(workspace.thread, thread.id)
          assert.strictEqual(workspace.base, 'main')

          const agent = yield* kernel.invoke(agentsGet, { id: 'default' })
          assert.include(
            agent.tools.map(tool => tool.operationId),
            'workspaces.integrate',
            'the default agent gains workspaces.integrate because the workspace plugin is loaded',
          )

          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Write inside.txt.' }] })
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'completed')

          assert.isTrue(yield* fs.exists(path.join(workspace.path, 'inside.txt')), 'the file lands in the thread workspace')
          assert.isFalse(yield* fs.exists(path.join(dirs.project, 'inside.txt')), 'the project root is untouched')
          assert.strictEqual(yield* fs.readFileString(path.join(workspace.path, 'inside.txt')), 'thread work\n')
        })
        return yield* Effect.provide(scenario, services)
      }),
    60_000,
  )

  live(
    'mao chat new --workspace creates the workspace; mao workspaces list shows it and integrate lands the turn',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* initRepo(dirs.project)
        const script = path.join(dirs.root, 'turns.json')
        yield* fs.writeFileString(
          script,
          JSON.stringify([{ toolCalls: [{ name: 'fs_write', params: { path: 'inside.txt', content: 'cli work\n' } }] }, { text: ['Done.'] }]),
        )

        const chat = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['chat', 'new', 'Write inside.txt', '--workspace', '--yes'],
          env: { NOTRECODE_SCRIPTED_MODEL: script },
        })
        assert.isTrue(chat.success, chat.output)
        assert.include(chat.output, 'workspace ')
        assert.include(chat.output, 'completed')

        const listed = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['workspaces', 'list'] })
        assert.isTrue(listed.success, listed.output)
        const [thread, base, workspacePath] = (listed.output.trim().split('\n')[0] ?? '').split('\t')
        assert.isString(thread)
        assert.strictEqual(base, 'main')
        assert.isString(workspacePath)
        assert.isTrue(yield* fs.exists(path.join(workspacePath ?? '', 'inside.txt')), 'the CLI turn wrote in the workspace')
        assert.isFalse(yield* fs.exists(path.join(dirs.project, 'inside.txt')))

        const integrated = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['workspaces', 'integrate', thread ?? ''] })
        assert.isTrue(integrated.success, integrated.output)
        // Dogfooding (plans/21-dogfood.md): the human output was the raw result, whose `upToDate: false` read as a failure.
        assert.match(integrated.stdout, new RegExp(`^integrated 1 revision\\(s\\) of thread ${thread}: main → [a-z]{12}$`, 'mu'))
        assert.include(integrated.stderr, '`jj new main` starts on it')
        assert.strictEqual(yield* jj(['file', 'show', '-r', 'main', 'inside.txt'], dirs.project), 'cli work\n')
      }),
    90_000,
  )

  live(
    'mao workspaces create/path/snapshot/status/remove drive one thread workspace; status equals the workspaces.status operation',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* initRepo(dirs.project)
        const run = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const thread = parse<{ id: string }>((yield* run(['threads', 'new', 'isolated', '--json'])).stdout).id

        const created = yield* run(['workspaces', 'create', thread, '--base', 'main', '--json'])
        assert.isTrue(created.success, created.output)
        const workspace = parse<{ path: string; base: string; thread: string }>(created.stdout)
        assert.deepStrictEqual([workspace.thread, workspace.base], [thread, 'main'])
        assert.isTrue(yield* fs.exists(workspace.path))
        assert.strictEqual((yield* run(['workspaces', 'path', thread])).stdout.trim(), workspace.path)
        const again = yield* run(['workspaces', 'create', thread])
        assert.isFalse(again.success, 'one workspace per thread')

        yield* fs.writeFileString(path.join(workspace.path, 'feature.txt'), 'feature\n')
        const snapshot = yield* run(['workspaces', 'snapshot', thread, '-m', 'feat: add feature.txt', '--json'])
        assert.isTrue(snapshot.success, snapshot.output)
        assert.strictEqual(parse<{ description: string }>(snapshot.stdout).description.trim(), 'feat: add feature.txt')

        const status = yield* run(['workspaces', 'status', thread, '--json'])
        assert.isTrue(status.success, status.output)
        const viaOperation = yield* run(['ops', 'run', 'workspaces.status', JSON.stringify({ thread })])
        assert.deepStrictEqual(JSON.parse(status.stdout), JSON.parse(viaOperation.stdout))
        const human = yield* run(['workspaces', 'status', thread])
        assert.include(human.stdout, 'feat: add feature.txt')
        assert.include(human.stdout, `revisions above main:`)

        const unattended = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['workspaces', 'remove', thread] })
        assert.isFalse(unattended.success)
        assert.include(unattended.failure?.hint ?? '', '--yes')
        const guarded = yield* run(['workspaces', 'remove', thread, '--yes'])
        assert.isFalse(guarded.success, 'unintegrated work is kept without --force')
        assert.isTrue(yield* fs.exists(workspace.path))

        const removed = yield* run(['workspaces', 'remove', thread, '--yes', '--force', '--json'])
        assert.isTrue(removed.success, removed.output)
        assert.isFalse(yield* fs.exists(workspace.path))
        const gone = yield* run(['workspaces', 'path', thread])
        assert.strictEqual(gone.exitCode, 4)
      }),
    90_000,
  )
})

describe.concurrent('a thread with no workspace yet', () => {
  live(
    'mao workspaces recipe previews and names the command that creates the workspace',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* initRepo(dirs.project)
        const run = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const thread = parse<{ id: string }>((yield* run(['threads', 'new', 'recipe first', '--json'])).stdout).id

        const preview = yield* run(['workspaces', 'recipe', thread])
        assert.isTrue(preview.success, preview.output)
        // The preview is the answer; the missing workspace and its one next step are diagnostics.
        assert.include(preview.stdout, 'preview for')
        assert.include(preview.stderr, `thread ${thread} has no workspace yet`)
        assert.include(preview.stderr, `mao workspaces create ${thread}`)
      }),
    60_000,
  )
})

describe.concurrent('workspaces that span several repositories', () => {
  live(
    'a folder of repositories: mao workspaces project/create/diff/integrate cover every repository in one action',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        const folder = path.join(dirs.root, 'multi')
        yield* fs.makeDirectory(folder, { recursive: true })
        yield* initRepo(path.join(folder, 'api'))
        yield* initRepo(path.join(folder, 'web'))
        const run = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: folder, args })

        const project = parse<{ kind: string; source: string; repos: ReadonlyArray<{ name: string; vcs: string }> }>(
          (yield* run(['workspaces', 'project', folder, '--json'])).stdout,
        )
        assert.deepStrictEqual(
          [project.kind, project.source, project.repos.map(repo => [repo.name, repo.vcs])],
          [
            'multi',
            'folder',
            [
              ['api', 'jj'],
              ['web', 'jj'],
            ],
          ],
        )
        const humanProject = yield* run(['workspaces', 'project', folder])
        assert.include(humanProject.stdout, 'multi\tfolder')
        assert.include(humanProject.stdout, 'api\tjj')

        const thread = parse<{ id: string }>((yield* run(['threads', 'new', 'two repositories', '--json'])).stdout).id
        const created = yield* run(['workspaces', 'create', thread, '--base', 'main', '--json'])
        assert.isTrue(created.success, created.output)
        const workspace = parse<{ vcs: string; path: string; repos: ReadonlyArray<{ name: string; path: string }> }>(created.stdout)
        assert.strictEqual(workspace.vcs, 'multi')
        assert.deepStrictEqual(
          workspace.repos.map(repo => repo.name),
          ['api', 'web'],
        )
        for (const repo of workspace.repos) assert.isTrue(yield* fs.exists(repo.path))

        // One change in each repository: a single diff call reports both, and a single integrate lands both.
        yield* fs.writeFileString(path.join(workspace.path, 'api', 'a.txt'), 'api work\n')
        yield* fs.writeFileString(path.join(workspace.path, 'web', 'w.txt'), 'web work\n')
        const diff = parse<{ repos: ReadonlyArray<{ name: string; patch: string }> }>((yield* run(['workspaces', 'diff', thread, '--json'])).stdout)
        assert.deepStrictEqual(
          diff.repos.map(repo => repo.name),
          ['api', 'web'],
        )
        assert.include(diff.repos.find(repo => repo.name === 'api')?.patch ?? '', 'api work')
        assert.include(diff.repos.find(repo => repo.name === 'web')?.patch ?? '', 'web work')

        const humanStatus = yield* run(['workspaces', 'status', thread])
        assert.include(humanStatus.stdout, '## api')
        assert.include(humanStatus.stdout, '## web')

        const snapshot = yield* run(['workspaces', 'snapshot', thread, '-m', 'feat: two repositories', '--json'])
        assert.isTrue(snapshot.success, snapshot.output)
        assert.deepStrictEqual(
          parse<{ repos: ReadonlyArray<{ name: string }> }>(snapshot.stdout).repos.map(repo => repo.name),
          ['api', 'web'],
        )

        const integrated = yield* run(['workspaces', 'integrate', thread, '--json'])
        assert.isTrue(integrated.success, integrated.output)
        const result = parse<{
          baseAdvanced: boolean
          revisions: ReadonlyArray<{ changeId: string }>
          repos: ReadonlyArray<{ name: string; baseAdvanced: boolean }>
        }>(integrated.stdout)
        assert.isTrue(result.baseAdvanced)
        assert.deepStrictEqual(
          result.repos.map(repo => [repo.name, repo.baseAdvanced]),
          [
            ['api', true],
            ['web', true],
          ],
        )
        const human = yield* run(['workspaces', 'integrate', thread])
        assert.include(human.stdout, 'across 2 repositories')
        // Both base bookmarks moved: the work is on main in each repository.
        for (const repo of ['api', 'web']) {
          const file = repo === 'api' ? 'a.txt' : 'w.txt'
          assert.strictEqual((yield* jj(['file', 'show', '-r', 'main', file], path.join(folder, repo))).trim(), `${repo} work`)
        }

        // The recorded session is the human output of the three commands, with ids and paths as placeholders.
        const transcript = [
          `$ mao workspaces project <folder>\n${projectLines(project)}`,
          `$ mao workspaces create <thread> --base main\n<workspace>\nworkspace thread-<thread> from main (${workspace.repos.length} repositories: ${workspace.repos.map(repo => repo.name).join(', ')}); \`mao workspaces remove <thread> --yes\` undoes it.\n`,
          `$ mao workspaces integrate <thread>\nintegrated ${result.revisions.length} revision(s) of thread <thread> across ${result.repos.length} repositories: main → ${(result.revisions[0]?.changeId ?? '').slice(0, 12)}\n${result.repos.map(repo => `${repo.name}\tjj\t${repo.baseAdvanced ? 'integrated' : 'up to date'}`).join('\n')}\nnote: \`jj new main\` starts on it; \`mao workspaces remove <thread>\` drops the workspace.\n`,
        ].join('\n')
        yield* recordOutput({
          name: 'workspaces-multirepo',
          command: 'mao workspaces project <folder>; mao workspaces create <thread> --base main; mao workspaces integrate <thread>',
          text: transcript,
          replace: [[(result.revisions[0]?.changeId ?? '').slice(0, 12), '<change>']],
        })

        yield* run(['workspaces', 'remove', thread, '--yes', '--json'])
        assert.isFalse(yield* fs.exists(workspace.path))
      }),
    90_000,
  )
})

/** The rendered `workspaces project` output, kept for the recorded artifact. */
const projectLines = (project: { kind: string; source: string; repos: ReadonlyArray<{ name: string; vcs: string }> }) =>
  `${project.kind}\t${project.source}\n${project.repos.map(repo => `${repo.name}\t${repo.vcs}`).join('\n')}\n`
