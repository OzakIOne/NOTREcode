import { Story } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { CloudSheetEvents } from '@notrecode/web-plugin/cloud-sheet'
import { Effect } from 'effect'
import { CloudAdd } from '../src/ui/cloud-add-part.ts'
import { ThreadViewMessage } from '../src/ui/thread-view-part.ts'

const draft = { message: 'Check the release notes', environment: '', clone: '', verified: false, link: '' }
const props = { id: 'cloud-add', anchor: 'thread-start-host', provider: 'codex' as const, path: '/srv/app', message: draft.message ?? '', draft }

describe('the Codex or Claude Code sheet in the new-thread page', () => {
  // The sheet's close names the chip only when a session was recorded: opening and closing with none leaves This machine.
  it.effect('a sheet closed with a recorded session sets the chip to its provider', () =>
    Effect.gen(function* () {
      const story = yield* Story.make(CloudAdd, props)
      story
        .send(CloudSheetEvents.Closed({ session: 'session-1', draft }))
        .emitted(ThreadViewMessage.ClosedAdd({ result: '', cloudDraft: draft, cloudRun: 'codex' }))
    }),
  )

  it.effect('a sheet closed with no session leaves the chip alone: the message carries no provider', () =>
    Effect.gen(function* () {
      const story = yield* Story.make(CloudAdd, { ...props, provider: 'claude' })
      story.send(CloudSheetEvents.Closed({ session: '', draft })).emitted(ThreadViewMessage.ClosedAdd({ result: '', cloudDraft: draft }))
    }),
  )
})
