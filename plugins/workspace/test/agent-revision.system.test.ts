import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { runsRecord } from '@notrecode/runs'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { workspacePlugin } from '../src/index.ts'
import { workspacesCreate } from '../src/contracts.ts'
import { Effect, FileSystem, Path, Schema, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { agentRun } from '@notrecode/agent-loop'
import { scratch, session } from '@notrecode/agent-loop-test/harness'

/** JJ has no identity on a fresh machine: the child processes get one explicitly instead of touching the user's config. */
const jjEnvironment = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' }

const jj = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('jj', args, { cwd, env: jjEnvironment, extendEnv: true, stdin: 'ignore' }))
      const [exitCode, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' })
      if (Number(exitCode) !== 0) return yield* Effect.die(`jj ${args.join(' ')} exited ${exitCode}`)

      return stdout.trim()
    }),
  )

const RepoRevision = Schema.Struct({ name: Schema.String, vcs: Schema.String, changeId: Schema.String, commitId: Schema.String })
const Revision = Schema.Struct({ changeId: Schema.String, commitId: Schema.String, repos: Schema.optionalKey(Schema.Array(RepoRevision)) })
const StepData = Schema.Struct({ workspace: Schema.NullOr(Revision) })

/** `jj log -r @` without `--ignore-working-copy`: JJ snapshots the working copy first, as a user running it would. */
const currentRevision = (cwd: string) =>
  Effect.map(jj(['log', '--no-graph', '-r', '@', '-T', String.raw`change_id ++ "\t" ++ commit_id`], cwd), line => {
    const [changeId = '', commitId = ''] = line.split('\t')
    return { changeId, commitId }
  })

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

describe('run records in a real JJ thread workspace (RP2)', () => {
  live(
    'each model step records the revision of the thread workspace as JJ reports it, including files the turn just wrote',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const project = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-rp2-' }), 'project')
        yield* fs.makeDirectory(project)
        yield* jj(['git', 'init'], project)
        yield* fs.writeFileString(path.join(project, 'README.md'), 'base\n')
        yield* jj(['describe', '-m', 'base'], project)
        yield* jj(['bookmark', 'create', 'main', '-r', '@'], project)
        yield* jj(['new'], project)

        const turns = [
          { text: ['Writing.'], toolCalls: [{ name: 'fs_write', params: { path: 'notes.txt', content: 'from the turn\n' } }] },
          { text: ['Done.'] },
        ]
        const result = yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools: ['fs.write'] }] },
            turns,
            // The distribution's own workspace plugin is left out: this one brings the test's JJ identity.
            without: ['workspace'],
            plugins: [workspacePlugin({ environment: jjEnvironment })],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'notes' })
            const asThread = withInvocation(human('local', { scope: { thread: thread.id }, correlationId: 'rp2' }))
            const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project }).pipe(asThread)
            const before = yield* currentRevision(workspace.path).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'write notes.txt' }] })
            const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
            assert.strictEqual(run.state, 'completed')
            const record = yield* kernel.invoke(runsRecord, { runId: run.runId })

            return { workspace, before, record }
          }),
        )
        assert.strictEqual(yield* fs.readFileString(path.join(result.workspace.path, 'notes.txt')), 'from the turn\n', 'the tool wrote in the thread workspace')
        const after = yield* currentRevision(result.workspace.path)
        const recorded = yield* Effect.forEach(['step:1:model', 'step:2:model'], name =>
          Schema.decodeUnknownEffect(StepData)(result.record.entries.find(entry => entry.name === name)?.data),
        )
        assert.deepStrictEqual(recorded[0]?.workspace, { ...result.before, repos: [] }, 'step 1 saw the workspace before the write')
        assert.deepStrictEqual(recorded[1]?.workspace, { ...after, repos: [] }, 'step 2 saw the commit holding notes.txt')
        assert.notStrictEqual(after.commitId, result.before.commitId, 'the write changed the working-copy commit')
        assert.strictEqual(after.changeId, result.before.changeId, 'the change id stays the same across the snapshot')
      }),
    // Real `jj` processes and one full-runtime boot: ~3 s alone, far more on a loaded machine.
    60_000,
  )
})

describe('run records in a multi-repo thread workspace', () => {
  live(
    'a step records every repository of a multi-repo workspace, so a run record covers all of them',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const project = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-rp2-multi-' }), 'workspace')
        yield* fs.makeDirectory(project, { recursive: true })
        for (const name of ['api', 'web']) {
          const repo = path.join(project, name)
          yield* fs.makeDirectory(repo, { recursive: true })
          yield* jj(['git', 'init'], repo)
          yield* fs.writeFileString(path.join(repo, 'README.md'), 'base\n')
          yield* jj(['describe', '-m', 'base'], repo)
          yield* jj(['bookmark', 'create', 'main', '-r', '@'], repo)
          yield* jj(['new'], repo)
        }

        const turns = [
          {
            text: ['Writing in both.'],
            toolCalls: [
              { name: 'fs_write', params: { path: 'api/a.txt', content: 'api from the turn\n' } },
              { name: 'fs_write', params: { path: 'web/w.txt', content: 'web from the turn\n' } },
            ],
          },
          { text: ['Done.'] },
        ]
        const result = yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools: ['fs.write'] }] },
            turns,
            // The distribution's own workspace plugin is left out: this one brings the test's JJ identity.
            without: ['workspace'],
            plugins: [workspacePlugin({ environment: jjEnvironment })],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'two repos' })
            const asThread = withInvocation(human('local', { scope: { thread: thread.id }, correlationId: 'rp2-multi' }))
            const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project }).pipe(asThread)
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'write in both repositories' }] })
            const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
            assert.strictEqual(run.state, 'completed')
            const record = yield* kernel.invoke(runsRecord, { runId: run.runId })

            return { workspace, record }
          }),
        )
        assert.strictEqual(yield* fs.readFileString(path.join(result.workspace.path, 'api', 'a.txt')), 'api from the turn\n')
        assert.strictEqual(yield* fs.readFileString(path.join(result.workspace.path, 'web', 'w.txt')), 'web from the turn\n')

        const recorded = yield* Schema.decodeUnknownEffect(StepData)(result.record.entries.find(entry => entry.name === 'step:2:model')?.data)
        assert.strictEqual(recorded.workspace?.repos?.length, 2, 'both repositories are in the step record')
        for (const repo of recorded.workspace?.repos ?? []) {
          const after = yield* currentRevision(path.join(result.workspace.path, repo.name))
          assert.strictEqual(repo.changeId, after.changeId, `${repo.name}: the record holds the change id after the turn`)
          assert.strictEqual(repo.commitId, after.commitId, `${repo.name}: the record holds the commit the turn wrote`)
        }
      }),
    60_000,
  )
})
