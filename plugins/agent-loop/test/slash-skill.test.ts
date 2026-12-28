import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ModelRequest } from '@notrecode/models/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session, settled } from './harness.ts'

/** DSH's `/skill`: a person's message that starts with `/<skill>` loads that skill's instructions into the turn. */

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

const prompt = (request: ModelRequest | undefined) => JSON.stringify(request?.messages ?? [])

describe('a /skill message', () => {
  live('loads the named skill into the turn, and a message without one loads nothing', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const project = path.join(dirs.home, 'other')
      const folder = path.join(project, '.agents', 'skills', 'release-notes')
      yield* fs.makeDirectory(folder, { recursive: true })
      yield* fs.writeFileString(
        path.join(folder, 'SKILL.md'),
        '---\nname: release-notes\ndescription: Write release notes.\n---\nGroup the changes by area and lead with the user-visible ones.\n',
      )
      const seen: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { defaultModel: 'scripted/default' },
          turns: [
            request => {
              seen.push(request)
              return { text: ['plain'] }
            },
            request => {
              seen.push(request)
              return { text: ['notes'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          assert.include(JSON.stringify(yield* kernel.invokeEncoded('skills.list', { project })), 'release-notes')
          const thread = yield* kernel.invoke(threadsCreate, { title: 'slash', project })
          const turn = (text: string) =>
            Effect.gen(function* () {
              yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
              const run = yield* kernel.invoke(agentRun, { threadId: thread.id })
              yield* settled(run.runId)
            })
          yield* turn('what changed this week?')
          assert.notInclude(prompt(seen[0]), 'lead with the user-visible ones', 'no /skill, no skill')
          yield* turn('/release-notes for this week')
          assert.include(prompt(seen[1]), 'Group the changes by area and lead with the user-visible ones.')
          assert.include(prompt(seen[1]), 'The person asked for the release-notes skill')
        }),
      )
    }),
  )

  live('a @skill: mention anywhere in a message loads that skill the same way', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const folder = path.join(dirs.home, 'skills', 'release-notes')
      yield* fs.makeDirectory(folder, { recursive: true })
      yield* fs.writeFileString(
        path.join(folder, 'SKILL.md'),
        '---\nname: release-notes\ndescription: Write release notes.\n---\nLead with the user-visible ones.\n',
      )
      const seen: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { defaultModel: 'scripted/default' },
          turns: [
            request => {
              seen.push(request)
              return { text: ['notes'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          assert.include(JSON.stringify(yield* kernel.invokeEncoded('skills.list', { thread: 'missing' })), 'release-notes')
          const thread = yield* kernel.invoke(threadsCreate, { title: 'mention' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'write this week up with @skill:release-notes please' }] })
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id })
          yield* settled(run.runId)
          assert.include(prompt(seen[0]), 'Lead with the user-visible ones.')
          // The loop resolves files, threads and agents itself; a skill mention gets no "could not be resolved" line.
          assert.notInclude(prompt(seen[0]), 'could not be resolved')
        }),
      )
    }),
  )
})
