import { ContextCards, uiContextCards } from '@notrecode/runtime-contracts/context-cards'
import { defineScenes } from '@notrecode/ui-scenes/contracts'
import { Schema } from 'effect'
import { delegationThreadBackgroundJobs } from '../src/contracts.ts'
import { backgroundJobsCard } from '../src/ui-metadata.ts'

/**
 * The Background commands card in the thread's context column (`backgroundJobsCard`): the column answers `ui.contextCards`
 * with the card `ContextCards.view` draws from a `delegation.threadBackgroundJobs` answer encoded by the operation's own
 * Schema, so a scene shows exactly the view the kernel would send. One command runs, with its Stop; one was stopped and one
 * ended by itself, each with how it ended.
 */

const threadId = 't1'
const now = 1_796_490_000_000
const minute = 60_000

const jobsAnswer = Schema.decodeUnknownSync(Schema.Json)(
  Schema.encodeSync(delegationThreadBackgroundJobs.output)({
    rows: [
      {
        id: 'call-dev',
        callId: 'call-dev',
        name: 'Start the web app',
        command: 'pnpm run dev --port 0',
        mark: 'running',
        startedAt: now - 4 * minute,
        since: now - 4 * minute,
        result: '',
        outcome: '',
      },
      {
        id: 'call-watch',
        callId: 'call-watch',
        name: 'Watch the unit tests',
        command: 'pnpm exec vitest --watch',
        mark: 'stopped',
        startedAt: now - 9 * minute,
        since: null,
        result: 'stopped',
        outcome: 'stopped · 6m',
      },
      {
        id: 'call-build',
        callId: 'call-build',
        name: 'Build the docs',
        command: 'pnpm run docs:build',
        mark: 'passed',
        startedAt: now - 8 * minute,
        since: null,
        result: 'exit 0',
        outcome: 'exit 0 · 2m',
      },
    ],
    count: 3,
    running: 1,
    countText: '1 of 3 running',
  }),
)

const card = ContextCards.view({ now, card: backgroundJobsCard, answer: jobsAnswer, threadId })

const cards = {
  operation: 'ui.contextCards',
  reply: { ok: true, output: Schema.decodeUnknownSync(Schema.Json)(Schema.encodeSync(uiContextCards.output)(card === null ? [] : [card])) },
} as const

export default defineScenes({
  plugin: 'delegation',
  scenes: [
    {
      id: 'delegation-background-commands-empty',
      label: 'A thread that left nothing running: the column draws no Background commands card',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [{ operation: 'ui.contextCards', reply: { ok: true, output: [] } }],
    },
    { id: 'delegation-background-commands-loading', label: 'Reading the thread’s cards', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'delegation-background-commands-error',
      label: 'Reading the thread’s cards failed',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'ui.contextCards', reply: { ok: false, error: 'UiFailure: reading the thread’s cards failed' } }],
    },
    {
      id: 'delegation-background-commands',
      label: 'One command runs with its live time and a Stop, one was stopped and one ended by itself',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [cards],
    },
    {
      id: 'delegation-background-commands-phone',
      label: 'The same Background commands card at 390 px',
      state: 'phone',
      viewport: 'phone',
      fixtures: [cards],
    },
  ],
})
