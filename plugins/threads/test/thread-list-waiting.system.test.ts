import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schedule, Schema } from 'effect'
import { liveTimeout, openSession, openThreads, platform, seeText, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * Threads that only wait, in the real app at 1280 and 390 px (owner, 2026-12-23: "why are these 2 threads shown as
 * "running" thats just plain wrong??"): one waits for its CLI's background job, one has a subagent that does, one works.
 * The first two stand under Waiting and only the third under Running. The rules are `thread-sections.test.ts`'s; this
 * holds that the server's facts, its counts and the drawn list agree.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/thread-list-waiting/`.
 */
const artifacts = `${import.meta.dirname}/../artifacts`
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
  { name: 'desktop-dark', width: 1280, height: 800, colorScheme: 'dark' },
]
const Created = Schema.Struct({ id: Schema.String })
const Card = Schema.Struct({
  waiting: Schema.Number,
  finished: Schema.Number,
  rows: Schema.Array(Schema.Struct({ openThreadId: Schema.NullOr(Schema.String) })),
})
const every = Schedule.spaced('200 millis')

describe('web: threads that only wait stand under Waiting', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a thread with a background job and a lead whose subagent waits leave Running to the one that works',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-thread-list-waiting-' })
          const [shims, login, gate] = [path.join(scratch, 'bin'), path.join(scratch, 'login', '.claude'), path.join(scratch, 'done')]
          for (const directory of [shims, login, path.join(artifacts, 'thread-list-waiting')]) yield* fs.makeDirectory(directory, { recursive: true })
          yield* Effect.addFinalizer(() => Effect.ignore(fs.writeFileString(gate, '')))
          const job = 'Fleet tests of the thread list'
          const fake = path.resolve(import.meta.dirname, '..', '..', 'agent-runtimes', 'test', 'fixtures', 'fake-claude-warm.mjs')
          yield* fs.writeFileString(
            path.join(shims, 'claude'),
            `#!/bin/sh\n[ "$1" = "--version" ] && { echo '2.1.332 (Claude Code)'; exit 0; }\n[ "$1" = "auth" ] && { echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}'; exit 0; }\nFAKE_WARM_TASK_NAME='${job}' FAKE_WARM_TASK_GATE='${gate}' exec '${process.execPath}' '${fake}' "$@"\n`,
          )
          yield* fs.chmod(path.join(shims, 'claude'), 0o755)
          const script = JSON.stringify([
            {
              match: 'Lead the fixes',
              toolCalls: [{ name: 'agent_delegate', params: { tasks: [{ task: 'Quick: fix the red checks', agent: 'worker', title: 'Fix the red checks' }] } }],
            },
            ...Array.from({ length: 3 }, () => ({ match: 'Lead the fixes', text: ['Delegated.'] })),
            { match: 'Quick: fix the red checks', text: ['Two of the three are fixed.'] },
            {
              match: 'Write the release notes',
              toolCalls: [{ name: 'shell_run', params: { command: `while [ ! -e ${gate} ] && [ -d ${path.dirname(gate)} ]; do sleep 0.05; done` } }],
            },
            { match: 'Write the release notes', text: ['Written.'] },
            { match: 'Read the landing plan', text: ['It lands in three steps.'] },
          ])
          const { open, paths, pageErrors, invoke } = yield* openSession(script, {
            devArgs: ['--project', path.resolve(import.meta.dirname, '..')],
            env: {
              HOME: path.dirname(login),
              CLAUDE_CONFIG_DIR: login,
              PATH: `${shims}:${process.env.PATH ?? ''}`,
              NOTRECODE_WEB_ENABLE: 'agent-runtimes',
              NOTRECODE_WEB_OWNER: '1',
            },
            artifacts,
          })
          yield* invoke('config.set', {
            key: 'agent-loop.agents',
            value: [
              { id: 'default', tools: ['agent.delegate', 'shell.run'], model: 'scripted/default' },
              { id: 'worker', tools: [], model: 'scripted/default' },
            ],
          })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
          yield* invoke('config.set', { key: 'threads.waitingAfterMinutes', value: 0 })
          const start = Effect.fn('thread start')(function* (title: string, text: string, agent: string, wait: boolean) {
            const { id } = yield* Schema.decodeUnknownEffect(Created)(yield* invoke('threads.create', { title }))
            yield* invoke('messages.send', { thread: id, parts: [{ _tag: 'Text', text }] })
            yield* invoke('agent.run', { threadId: id, agent, wait })

            return id
          })
          yield* start('Landing plan', 'Read the landing plan', 'default', true)
          const lead = yield* start('Fix the checks of the web app', 'Lead the fixes', 'default', true)
          const card = Effect.flatMap(invoke('delegation.threadSubagents', { threadId: lead }), Schema.decodeUnknownEffect(Card))
          const settled = yield* card.pipe(Effect.repeat({ schedule: every, until: read => read.finished === 1 }), Effect.timeout('30 seconds'))
          const child = settled.rows[0]?.openThreadId ?? ''
          yield* invoke('messages.send', { thread: child, parts: [{ _tag: 'Text', text: 'BACKGROUND run the checks again' }] })
          yield* invoke('agent.run', { threadId: child, agent: 'claude-code' })
          yield* card.pipe(Effect.repeat({ schedule: every, until: read => read.waiting === 1 }), Effect.timeout('30 seconds'))
          const alone = yield* start('Test the thread list', 'BACKGROUND run the fleet tests', 'claude-code', false)
          const works = yield* start('Release notes', 'Write the release notes', 'default', false)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openThreads(page, viewport)
            yield* seeText(page, `#threads [data-thread="${works}"]`, 'Release notes')
            yield* seeText(page, `#threads [data-thread="${alone}"]`, job)
            const under = (thread: string) =>
              Effect.promise(() =>
                page.locator(`#threads [data-thread="${thread}"]`).evaluate(row => row.closest('[data-section]')?.getAttribute('data-section')),
              )
            yield* Effect.promise(() => page.locator('#threads [data-section="waiting"]').first().waitFor())
            assert.deepStrictEqual([yield* under(works), yield* under(alone), yield* under(lead)], ['running', 'waiting', 'waiting'])
            yield* paths.shoot(page, `thread-list-waiting/${viewport.name}.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
