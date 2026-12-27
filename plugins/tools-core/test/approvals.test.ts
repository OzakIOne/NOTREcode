import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { callersBesides } from '@notrecode/kernel-test/invocation'
import { Effect, Option, Schema } from 'effect'
import { type ApprovalMode, approvalsGetMode, approvalsSetMode, fsEdit, fsRead, fsWrite, shellKill, shellRun, workspaceRoot } from '../src/contracts.ts'
import { approvalsPlugin } from '../src/index.ts'
import { ModeNotSaved } from '../src/mode-not-saved.ts'
import { agentIn, alice, workspace as scratch } from './harness.ts'

/** Stands in for the processes plugin's operation: the approval policy guards it by id. */
const processesStart = defineOperation({
  id: 'processes.start',
  kind: 'mutation',
  input: Schema.Struct({ command: Schema.String }),
  output: Schema.Struct({ started: Schema.Boolean }),
})
const processes = definePlugin({
  id: 'fixture-processes',
  version: '1.0.0',
  operations: [processesStart],
  setup: Effect.succeed([contribute(processesStart).impl({ name: 'fake', run: () => Effect.succeed({ started: true }) })]),
})

/** A tool of another plugin that says itself that it writes files, and which input field names the place. */
const exportNotes = defineOperation({
  id: 'notes.export',
  kind: 'mutation',
  changesFiles: 'folder',
  input: Schema.Struct({ from: Schema.String, folder: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ files: Schema.Number }),
})
const notes = definePlugin({
  id: 'fixture-notes',
  version: '1.0.0',
  operations: [exportNotes],
  setup: Effect.succeed([contribute(exportNotes).impl({ name: 'fake', run: () => Effect.succeed({ files: 3 }) })]),
})

// The policy tests use project labels. Give those threads a real workspace independently of their approval mode.
const workspace = (options: Parameters<typeof scratch>[0]) =>
  Effect.gen(function* () {
    const { root } = yield* scratch()
    const folders = definePlugin({
      id: 'approval-test-workspace',
      version: '1.0.0',
      setup: Effect.succeed([contribute(workspaceRoot).impl({ name: 'thread-folder', strength: 'normal', run: () => Effect.succeed({ root }) })]),
    })
    return yield* scratch({ ...options, root, plugins: [folders] })
  })

describe('approvals', () => {
  it.live('ask: every workspace change by an agent asks; reads never ask; a human caller is the approver', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ approvals: {}, files: { 'a.txt': 'a\n' } })
      const agent = agentIn('t1')
      const asked = yield* Effect.flip(kernel.invoke(fsWrite, { path: 'b.txt', content: 'b' }).pipe(withInvocation(agent)))
      assert.isTrue(asked._tag === 'ApprovalRequired' && asked.reason.includes('fs.write writes b.txt'))
      assert.isTrue(asked._tag === 'ApprovalRequired' && asked.reason.includes('approval mode ask'))
      assert.strictEqual((yield* kernel.invoke(fsRead, { path: 'a.txt' }).pipe(withInvocation(agent))).content, '1: a')
      assert.isTrue((yield* kernel.invoke(fsWrite, { path: 'b.txt', content: 'b' }).pipe(withInvocation(alice))).created)
    }),
  )

  it.live('a tool of another plugin that declares it changes files is asked for like a file edit', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([approvalsPlugin({ projects: { web: 'auto-edit' } }), notes])
      const run = (input: typeof exportNotes.input.Type, who: typeof alice) => kernel.invoke(exportNotes, input).pipe(withInvocation(who))
      const asked = yield* Effect.flip(run({ from: 'a', folder: 'out' }, agentIn('t1')))
      assert.isTrue(asked._tag === 'ApprovalRequired')
      if (asked._tag === 'ApprovalRequired') assert.strictEqual(asked.reason, 'notes.export writes files in out (from: a) (approval mode ask)')
      const unnamed = yield* Effect.flip(run({ from: 'a' }, agentIn('t1')))
      if (unnamed._tag === 'ApprovalRequired') assert.include(unnamed.reason, 'notes.export writes files in the workspace (from: a)')
      const editor = agentIn('t1', 'web')
      assert.strictEqual((yield* run({ from: 'a', folder: 'out' }, editor)).files, 3, 'auto-edit lets it run')
      const settings = yield* Effect.flip(run({ from: 'a', folder: '.notrecode/plugins/a' }, editor))
      assert.strictEqual(settings._tag, 'ApprovalRequired', 'the project settings folder still asks')
      assert.strictEqual((yield* run({ from: 'a' }, alice)).files, 3, 'a person is the approver')
    }),
  )

  it.live('auto-edit lets file changes run and asks for commands; full-auto asks for nothing; the thread wins over the project', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ approvals: { projects: { web: 'auto-edit' }, threads: { yolo: 'full-auto' } } })
      const editor = agentIn('t1', 'web')
      assert.isTrue((yield* kernel.invoke(fsWrite, { path: 'c.txt', content: 'c' }).pipe(withInvocation(editor))).created)
      // shell.kill shares the command policy; asking happens before the job lookup.
      assert.strictEqual((yield* Effect.flip(kernel.invoke(shellKill, { jobId: 'job-x' }).pipe(withInvocation(editor))))._tag, 'ApprovalRequired')
      const yolo = agentIn('yolo', 'web')
      assert.strictEqual((yield* Effect.flip(kernel.invoke(shellKill, { jobId: 'job-x' }).pipe(withInvocation(yolo))))._tag, 'JobNotFound')
      assert.deepStrictEqual(yield* kernel.invoke(approvalsGetMode, {}).pipe(withInvocation(yolo)), { mode: 'full-auto', source: 'thread' })
      assert.deepStrictEqual(yield* kernel.invoke(approvalsGetMode, { project: 'web' }), { mode: 'auto-edit', source: 'project' })
      assert.deepStrictEqual(yield* kernel.invoke(approvalsGetMode, { project: 'other' }), { mode: 'ask', source: 'default' })
    }),
  )

  it.live('full-access lets every guarded call through: file edits, shell commands and processes; ask guards processes too', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ approvals: { defaultMode: 'full-access' } })
      const agent = agentIn('t1')
      assert.isTrue((yield* kernel.invoke(fsWrite, { path: 'e.txt', content: 'e' }).pipe(withInvocation(agent))).created)
      assert.strictEqual((yield* Effect.flip(kernel.invoke(shellKill, { jobId: 'job-x' }).pipe(withInvocation(agent))))._tag, 'JobNotFound')
      assert.deepStrictEqual(yield* kernel.invoke(approvalsGetMode, {}).pipe(withInvocation(agent)), { mode: 'full-access', source: 'default' })

      const open = yield* makeKernel([processes, approvalsPlugin({ defaultMode: 'full-access' })])
      assert.isTrue((yield* open.invoke(processesStart, { command: 'serve' }).pipe(withInvocation(agent))).started)
      const guarded = yield* makeKernel([processes, approvalsPlugin({ projects: { web: 'auto-edit' } })])
      const asked = yield* Effect.flip(guarded.invoke(processesStart, { command: 'serve' }).pipe(withInvocation(agentIn('t1', 'web'))))
      assert.isTrue(asked._tag === 'ApprovalRequired' && asked.reason.includes('processes.start runs: serve'), 'starting a process is a command, not an edit')
      assert.isTrue(asked._tag === 'ApprovalRequired' && asked.reason.includes('approval mode auto-edit'))
    }),
  )

  it.live('an approval names what the call would do: the command line or the edit, never "changes the workspace"', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ approvals: {}, files: { 'a.txt': 'a\n' } })
      const agent = agentIn('t1')

      const shell = yield* Effect.flip(kernel.invoke(shellRun, { command: 'node add.test.js' }).pipe(withInvocation(agent)))
      assert.isTrue(shell._tag === 'ApprovalRequired')
      if (shell._tag !== 'ApprovalRequired') return
      assert.include(shell.reason, 'node add.test.js')
      assert.include(shell.reason, 'approval mode ask')
      assert.notInclude(shell.reason, 'changes the workspace')

      const edited = yield* Effect.flip(kernel.invoke(fsEdit, { path: 'a.txt', edits: [{ old: 'a', new: 'b' }] }).pipe(withInvocation(agent)))
      assert.isTrue(edited._tag === 'ApprovalRequired')
      if (edited._tag !== 'ApprovalRequired') return
      assert.include(edited.reason, 'fs.edit a.txt: - a → + b')
      assert.notInclude(edited.reason, 'changes the workspace')
    }),
  )

  it.live('only a human changes a mode, so an agent cannot widen its own permissions; clearing falls back', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ approvals: { projects: { web: 'auto-edit' } } })
      const agent = agentIn('t1', 'web')
      const denied = yield* Effect.flip(kernel.invoke(approvalsSetMode, { level: 'thread', id: 't1', mode: 'full-auto' }).pipe(withInvocation(agent)))
      assert.isTrue(denied._tag === 'OperationDenied' && denied.reason.includes('Ask the user'))
      yield* kernel.invoke(approvalsSetMode, { level: 'thread', id: 't1', mode: 'ask' }).pipe(withInvocation(alice))
      assert.strictEqual((yield* Effect.flip(kernel.invoke(fsWrite, { path: 'd.txt', content: 'd' }).pipe(withInvocation(agent))))._tag, 'ApprovalRequired')
      yield* kernel.invoke(approvalsSetMode, { level: 'thread', id: 't1', mode: null }).pipe(withInvocation(alice))
      assert.deepStrictEqual(yield* kernel.invoke(approvalsGetMode, {}).pipe(withInvocation(agent)), { mode: 'auto-edit', source: 'project' })
      assert.isTrue((yield* kernel.invoke(fsWrite, { path: 'd.txt', content: 'd' }).pipe(withInvocation(agent))).created)
    }),
  )

  it.live('a client over MCP, a plan’s step, a trigger and a plugin are refused it as well, and the mode never moves', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ approvals: { projects: { web: 'ask' } } })
      // A guest is a person to the kernel, so the person mark alone admits it: `approvals.setMode` is also owner-only, and the
      // door refuses a guest or a paired device whatever it exposes (`packages/runtime/test/guest-exposure.test.ts`,
      // `packages/transport/src/exposure.ts`). Every other kind of caller is refused here, on the call itself.
      for (const participant of callersBesides('alice').filter(caller => caller.kind !== 'human')) {
        const denied = yield* Effect.flip(
          kernel
            .invoke(approvalsSetMode, { level: 'thread', id: 't1', mode: 'full-access' })
            .pipe(withInvocation({ participant, scope: { thread: 't1', project: 'web' }, correlationId: 'not-a-person' })),
        )
        assert.isTrue(denied._tag === 'OperationDenied' && denied.reason.includes('only a person may'), participant.id)
      }
      assert.strictEqual((yield* kernel.invoke(approvalsGetMode, { thread: 't1' })).mode, 'ask', 'a refused call changed no mode')
      yield* kernel.invoke(approvalsSetMode, { level: 'thread', id: 't1', mode: 'auto-edit' }).pipe(withInvocation(alice))
      assert.deepStrictEqual(yield* kernel.invoke(approvalsGetMode, { thread: 't1' }), { mode: 'auto-edit', source: 'thread' })
    }),
  )

  it.live('a thread’s kept mode wins over its project, and one that could not be written changes nothing', () =>
    Effect.gen(function* () {
      const threadModes = {
        of: (thread: string) => Effect.succeed(thread === 'yolo' ? Option.some<ApprovalMode>('full-access') : Option.none<ApprovalMode>()),
        save: () => Effect.fail(ModeNotSaved.from({ message: 'the disk is full' })),
      }
      const { kernel } = yield* workspace({ approvals: { projects: { web: 'ask' }, threadModes } })
      assert.isTrue((yield* kernel.invoke(fsWrite, { path: 'y.txt', content: 'y' }).pipe(withInvocation(agentIn('yolo', 'web')))).created)
      assert.strictEqual(
        (yield* Effect.flip(kernel.invoke(fsWrite, { path: 'z.txt', content: 'z' }).pipe(withInvocation(agentIn('other', 'web')))))._tag,
        'ApprovalRequired',
      )
      const refused = yield* Effect.flip(kernel.invoke(approvalsSetMode, { level: 'thread', id: 'yolo', mode: 'ask' }).pipe(withInvocation(alice)))
      assert.strictEqual(refused._tag, 'ApprovalModeNotSaved')
      assert.include(refused.message, 'the one before still holds')
      assert.deepStrictEqual(yield* kernel.invoke(approvalsGetMode, {}).pipe(withInvocation(agentIn('yolo', 'web'))), { mode: 'full-access', source: 'thread' })
    }),
  )

  it.live('every mutating tool says in its description that it runs only when the user asked', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace({ approvals: {} })
      const operations = yield* kernel.operations
      const mutations = operations.filter(operation => operation.kind === 'mutation')
      assert.includeMembers(
        mutations.map(operation => operation.id),
        ['fs.write', 'fs.edit', 'fs.applyPatch', 'shell.run', 'shell.kill', 'approvals.setMode'],
      )
      // `shell.guard` is called by a launched session's own hook and `shell.readingProgram` by the plugin that launches it,
      // never by an agent or on a person's request: no "asked" to state.
      for (const operation of mutations.filter(each => each.id !== 'shell.guard' && each.id !== 'shell.readingProgram'))
        assert.include(operation.description ?? '', 'only when the user asked', operation.id)
    }),
  )
})
