import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { fill, notreCli, openSession, platform, press, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'

/**
 * A working thread's subagents under its row in the thread list, in the real app at 1280 and 390 px (owner 2026-12-11,
 * dshfiles' list): the lead turn delegates a child and both hold on a gate file, the turn also carries a Claude Code style
 * `Agent` call, and the list draws both under the thread's row with their models; once the gates open the rows go.
 *
 * Screenshots under `apps/web/artifacts/row-subagents/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const decodeRuns = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Struct({ runId: Schema.String }))))

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

describe('web: a working thread lists its subagents under its row', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "the thread list draws the running turn's delegated child and CLI subagent under the row, and drops them once it ends",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '..')
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-row-subagents-' })
          const gate = (viewport: Viewport) => path.join(gates, `${viewport.name}.open`)
          const held = (viewport: Viewport) => `while [ ! -e ${gate(viewport)} ]; do sleep 0.05; done; echo released`
          const script = JSON.stringify(
            viewports.flatMap(viewport => [
              {
                match: `Lead on ${viewport.name}`,
                toolCalls: [
                  { name: 'agent_delegate', params: { tasks: [{ task: `Gated child on ${viewport.name}`, agent: 'worker', title: 'gated child' }] } },
                ],
              },
              { match: `Lead on ${viewport.name}`, toolCalls: [{ name: 'shell_run', params: { command: held(viewport) } }] },
              { match: `Lead on ${viewport.name}`, text: ['Both done.'] },
              { match: `Gated child on ${viewport.name}`, toolCalls: [{ name: 'shell_run', params: { command: held(viewport) } }] },
              { match: `Gated child on ${viewport.name}`, text: ['Child done.'] },
            ]),
          )
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'row-subagents'), { recursive: true })
          const { open, paths, pageErrors, home } = yield* openSession(script, { devArgs: ['--project', project] })
          const agents = [
            { id: 'default', tools: ['shell.run', 'agent.delegate'] },
            { id: 'worker', tools: ['shell.run'] },
          ]
          for (const args of [
            ['config', 'set', 'agent-loop.agents', JSON.stringify(agents)],
            ['config', 'set', 'approvals.mode', 'full-access'],
          ])
            yield* notreCli(home, args)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* fill(page, '#message-draft', `Lead on ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            // The lead holds its own turn: its gated command runs.
            yield* seeText(page, '#messages', 'while [')
            const threadId = new URL(page.url()).searchParams.get('thread') ?? ''
            const runs = yield* notreCli(home, ['ops', 'run', 'runs.list', JSON.stringify({ threadId, kind: 'agent.turn', limit: 1 }), '--json'])
            const runId = Option.getOrElse(
              Option.map(decodeRuns(runs.trim()), found => found[0]?.runId ?? ''),
              () => '',
            )
            // What an external runtime posts for Claude Code's own subagent: an `Agent` call stamped with the turn.
            assert.notStrictEqual(runId, '', `the lead's turn is listed: ${runs}`)
            yield* notreCli(home, [
              'ops',
              'run',
              'messages.send',
              JSON.stringify({
                thread: threadId,
                parts: [
                  { _tag: 'Extension', kind: 'agent.step', data: { runId, step: 99 } },
                  { _tag: 'ToolCall', callId: `cli-${viewport.name}`, tool: 'Agent', input: { description: 'Map the plugin', model: 'haiku' } },
                  {
                    _tag: 'Extension',
                    kind: 'agent.subagent',
                    data: {
                      parent: `cli-${viewport.name}`,
                      activity: { _tag: 'Started', background: false, name: 'Map the plugin', task: null, model: 'haiku' },
                    },
                  },
                ],
              }),
            ])
            if (viewport.touch === true) yield* Effect.promise(() => page.locator('[data-wb-switch]', { hasText: 'Threads' }).click())
            yield* seeVisible(page, `[data-row-subagent="cli-${viewport.name}"]`, 30_000)
            const names = yield* Effect.promise(() => page.locator('[data-row-subagent]').allInnerTexts())
            assert.isTrue(
              names.some(text => text.includes('gated child')) && names.some(text => text.includes('Map the plugin') && text.includes('haiku')),
              `the delegated child and the CLI subagent are listed: ${names.join(' | ')}`,
            )
            yield* paths.shoot(page, `row-subagents/${viewport.name}-01-running.png`)

            yield* fs.writeFileString(gate(viewport), '')
            yield* seeAttached(page, '[data-row-subagents="0"]')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then per viewport one lead turn and one subagent turn, both held on a gate.
      240_000,
    )
  })
})
