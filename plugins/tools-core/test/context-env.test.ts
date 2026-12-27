import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { contextEnv } from '../src/context-env.ts'
import { shellEndThreadJobs, shellOutput, shellRun, type ShellRunResult, shellThreadJobs, WorkspaceRootMissing, workspaceRoot } from '../src/contracts.ts'
import { ReadingShell } from '../src/reading-shell.ts'
import { sandboxExecCommand } from '../src/sandbox-darwin.ts'
import { sandboxCommand } from '../src/sandbox-settings.ts'
import { ShellJobs } from '../src/shell.ts'
import { WrittenCommand } from '../src/written-command.ts'
import { agentIn, alice, workspace } from './harness.ts'

/** The prefix the wrapper writes ahead of the command, read back: what a `shell.run` in this turn is handed. */
const handed = (ran: ShellRunResult) => (ran._tag === 'Completed' ? ran.stdout : ran._tag)

describe('the context a turn exports into its shell', () => {
  it.live(
    "names the turn's agent, so a nested notre call acts as it; a person's command names none",
    () =>
      Effect.gen(function* () {
        const { kernel, root } = yield* workspace({ tools: { turnContext: { project: 'p' } } })
        const echo = kernel.invoke(shellRun, { command: 'printf "%s|%s" "$NOTRE_AGENT_ID" "$NOTRE_THREAD_ID"' })

        const fromTurn = yield* echo.pipe(withInvocation(agentIn('t1', root)))
        assert.strictEqual(fromTurn._tag === 'Completed' ? fromTurn.stdout : fromTurn._tag, 'claude|t1')
        // Scoped to a thread too, so only the agent tells the two apart.
        const fromPerson = yield* echo.pipe(withInvocation({ ...alice, scope: { thread: 't1', project: root } }))
        assert.strictEqual(fromPerson._tag === 'Completed' ? fromPerson.stdout : fromPerson._tag, '|t1')
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    20_000,
  )

  /**
   * A thread with no folder has no root to export, and `workspace.root` says so by dying: the prefix is a decoration and
   * never a reason to fail the command. The shell's own body is what refuses such a thread, so a stub stands in for it
   * here and the test reads the prefix alone.
   */
  it.live('a thread with no folder exports no workspace root, and the call it decorates still runs', () =>
    Effect.gen(function* () {
      const noFolderRoot = definePlugin({
        id: 'test-no-folder-root',
        version: '0.0.0',
        operations: [workspaceRoot],
        setup: Effect.succeed([
          contribute(workspaceRoot).impl({
            name: 'test',
            strength: 'default',
            run: () => Effect.die(new WorkspaceRootMissing({ message: 'Thread t9 has no folder.' })),
          }),
        ]),
      })
      const stubShell = definePlugin({
        id: 'test-shell',
        version: '0.0.0',
        operations: [shellRun],
        setup: Effect.succeed([
          contribute(shellRun).impl({
            name: 'stub',
            strength: 'default',
            run: input =>
              Effect.succeed({
                _tag: 'Completed' as const,
                status: 'exited' as const,
                exitCode: 0,
                stdout: input.command,
                stderr: '',
                stdoutDropped: 0,
                stderrDropped: 0,
              }),
          }),
        ]),
      })
      const withContextEnv = definePlugin({
        id: 'test-context-env',
        version: '0.0.0',
        setup: Effect.map(contextEnv({}), contribution => [contribution]),
      })
      const kernel = yield* makeKernel([withContextEnv, noFolderRoot, stubShell]).pipe(Effect.provide(ShellJobs.layer))
      const ran = yield* kernel.invoke(shellRun, { command: 'true' }).pipe(withInvocation(agentIn('t9')))
      assert.include(handed(ran), "export NOTRE_THREAD_ID='t9';", 'the thread travels with the command')
      assert.notInclude(handed(ran), 'export NOTRE_WORKSPACE=', 'a thread with no folder exports no root, and never another one')
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  )

  it.live('a background job keeps the command its agent wrote, not the exports that run in front of it', () =>
    Effect.gen(function* () {
      const { kernel, root } = yield* workspace({ tools: { turnContext: { project: "it's p" } } })
      const command = `printf %s "$NOTRE_THREAD_ID"; exec /bin/sleep 30`
      const started = yield* kernel.invoke(shellRun, { command, background: true }).pipe(withInvocation(agentIn('t1', root)))
      if (started._tag !== 'Started') return assert.fail('a background job answers with its id')
      const { own } = yield* kernel.invoke(shellThreadJobs, { threadId: 't1' })
      assert.deepStrictEqual(
        own.map(job => [job.jobId, job.name]),
        [[started.jobId, command]],
      )
      const read = yield* kernel.invoke(shellOutput, { jobId: started.jobId }).pipe(withInvocation(alice))
      assert.strictEqual(read.command, command)
      assert.deepStrictEqual(yield* kernel.invoke(shellEndThreadJobs, { threadId: 't1' }), { ended: own })
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  )
})

/** Runs until its job is stopped, or its scope closes. */
const endless = 'echo started; exec /bin/sleep 30'

describe('the choice of what happens at the time limit', () => {
  it.live(
    'reaches the command through the exports: kill ends it at the limit, background keeps it',
    () =>
      Effect.gen(function* () {
        const { kernel, root } = yield* workspace({ tools: { turnContext: { project: 'p' }, limits: { shellTimeoutMs: 1_500 }, shell: { detachAfterMs: 50 } } })
        const [killed, kept] = yield* Effect.all(
          [
            kernel.invoke(shellRun, { command: endless, onTimeout: 'kill' }).pipe(withInvocation(agentIn('t1', root))),
            kernel.invoke(shellRun, { command: endless, timeoutMs: 1_500, onTimeout: 'background' }).pipe(withInvocation(alice)),
          ],
          { concurrency: 'unbounded' },
        )
        assert.deepStrictEqual(
          [killed, kept].map(result => [result._tag, 'status' in result ? result.status : '']),
          [
            ['Completed', 'timedOut'],
            ['Backgrounded', 'running'],
          ],
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    20_000,
  )
})

describe('the command as it was written', () => {
  const commands = ['pnpm dev', "echo 'it'\\''s'; true", `export PORT='1'; pnpm dev`, `/bin/sh -c 'tail -f x'`]
  const context = [
    ['NOTRE_THREAD_ID', "t'; 1"],
    ['NOTRE_AGENT_ID', undefined],
    ['NOTRE_CLI', '/usr/bin/node /x/main.ts'],
  ] as const

  it.each(commands)('is read back from behind the exports: %s', command => {
    assert.strictEqual(WrittenCommand.of(WrittenCommand.withContext(context, command), { sandboxed: false }), command)
  })

  const inEither = (command: string) => [
    sandboxCommand({
      bwrap: '/usr/bin/bwrap',
      root: '/w s',
      cwd: '/w s',
      command,
      filter: '\\040\\000',
      network: false,
      allowWrite: [],
      caps: {},
      prlimit: undefined,
    }),
    sandboxExecCommand({ sandboxExec: '/usr/bin/sandbox-exec', profile: `(allow file-write* (subpath "/w's"))`, command }),
  ]

  it.each(commands)('is read back from inside either sandbox: %s', command => {
    for (const wrapped of inEither(command)) assert.strictEqual(WrittenCommand.of(WrittenCommand.withContext(context, wrapped), { sandboxed: true }), command)
  })

  it.each(commands)('is read back from the shell of a thread that only reads, with the sandbox off for the others: %s', command => {
    for (const wrapped of inEither(`${ReadingShell.prelude("/t mp/it's")}${command}`))
      assert.strictEqual(WrittenCommand.of(WrittenCommand.withContext(context, wrapped), { sandboxed: false }), command)
  })
})
