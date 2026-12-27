import { assert, describe } from '@effect/vitest'
import { agentContext, agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesList, messagesSend } from '@notrecode/threads/contracts'
import { Context, Effect } from 'effect'
import { accountIn, firstBootInSetup, live, messagesOf, scratch, session, spawns, textOf, threadWith, type Scratch } from './harness.ts'

/**
 * `codex exec --json` never reports how large a request was, so the steps of such a thread carried no size and the
 * context meter read the whole thread for it. The session's own file has the size.
 */

firstBootInSetup()

/** The size of each page of messages read for the meter; a turn that just ended still reads for itself, and is not counted. */
type Pages = Array<number>
const MeterRead = Context.Reference<boolean>('test/codex-context/MeterRead', { defaultValue: () => false })

/** One boot of an installation whose Codex account has a home of its own; `pages` gets what the meter reads. */
const boot = <A, E>(dirs: Scratch, pages: Pages, use: Effect.Effect<A, E, Kernel>) =>
  session(
    {
      ...dirs,
      mode: 'codex',
      plugins: [
        accountIn({ runtime: 'codex', account: 'codex-work', profileDir: `${dirs.home}/codex-work`, environment: profile => ({ CODEX_HOME: profile }) }),
        definePlugin({
          id: 'fixture-row-counter',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(messagesList).around({
              name: 'row-counter',
              band: 'innermost',
              wrap: next => input =>
                Effect.gen(function* () {
                  const page = yield* next(input)
                  if (yield* MeterRead) pages.push(page.messages.length)

                  return page
                }),
            }),
          ]),
        }),
      ],
    },
    use,
  )

const meter = (threadId: string, pages: Pages) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    pages.length = 0
    const { window } = yield* kernel.invoke(agentContext, { threadId, model: 'openai/gpt-5', summary: true }).pipe(Effect.provideService(MeterRead, true))
    assert.isNotEmpty(pages, 'the meter reads the thread')
    assert.isAtMost(
      pages.reduce((sum, count) => sum + count, 0),
      20,
      `pages of ${pages.join(', ')} messages`,
    )

    return window
  })

describe.concurrent('the context meter of a codex exec thread', () => {
  live(
    'shows the size Codex left in its session file and reads the newest messages only, also after a restart',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const pages: Pages = []
        const threadId = yield* boot(
          dirs,
          pages,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* threadWith('first')
            yield* Effect.forEach(
              Array.from({ length: 60 }, (_, index) => `earlier ${index}`),
              text => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }),
            )
            const ran = yield* kernel.invoke(agentRun, { threadId: thread, agent: 'codex', wait: true })
            assert.strictEqual(ran.state, 'completed')
            assert.deepInclude(yield* meter(thread, pages), { size: 258_400, used: 152_967 })

            return thread
          }),
        )
        // Nothing is kept in memory from before the restart.
        assert.deepInclude(yield* boot(dirs, pages, meter(threadId, pages)), { size: 258_400, used: 152_967 })
      }),
    spawns(1) + 5_000,
  )

  live(
    'an answer whose size never comes is still posted, and its turn ends as usual',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* boot(
          dirs,
          [],
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('size-never-comes')
            const ran = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
            assert.strictEqual(ran.state, 'completed')
            assert.include(textOf(yield* messagesOf(threadId)), 'prompt:size-never-comes')
          }),
        )
      }),
    spawns(1),
  )
})
