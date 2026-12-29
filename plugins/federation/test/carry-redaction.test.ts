import { assert, it } from '@effect/vitest'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { hostingExport } from '../src/contracts.ts'
import { startInstallation } from '../src/node.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { introduce } from './harness.ts'

it.live('redacts messages when moving a thread', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped()
    const a = yield* startInstallation({
      databasePath: path.join(directory, 'a.sqlite'),
      federation: { redaction: { rules: [{ _tag: 'Pattern', name: 'test-key', pattern: 'sk-test-[A-Za-z0-9]+' }] } },
    })
    const c = yield* startInstallation({ databasePath: path.join(directory, 'c.sqlite') })
    yield* introduce({ owner: a, target: c })
    const thread = yield* a.kernel.invoke(threadsCreate, { title: 'move' })
    const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
    yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [{ _tag: 'Text', text: 'key sk-test-abc123' }] })
    yield* a.kernel.invoke(hostingExport, { resource, to: { installation: c.did, url: c.url }, confirm: true })
    const moved = yield* c.kernel.invoke(messagesList, { thread: resource })
    const content = JSON.stringify(moved.messages)
    assert.notInclude(content, 'sk-test-abc123')
    assert.include(content, '[redacted:test-key]')
  }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
)

it.live('the preview counts redacted values per rule; unredacted: true ships them as stored', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped()
    const a = yield* startInstallation({
      databasePath: path.join(directory, 'a.sqlite'),
      federation: { redaction: { rules: [{ _tag: 'Pattern', name: 'test-key', pattern: 'sk-test-[A-Za-z0-9]+' }] } },
    })
    const c = yield* startInstallation({ databasePath: path.join(directory, 'c.sqlite') })
    yield* introduce({ owner: a, target: c })
    const thread = yield* a.kernel.invoke(threadsCreate, { title: 'move' })
    const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
    yield* a.kernel.invoke(messagesSend, {
      thread: resource,
      parts: [
        { _tag: 'Text', text: 'key sk-test-abc123' },
        { _tag: 'Text', text: 'again sk-test-def456' },
      ],
    })
    const to = { installation: c.did, url: c.url }
    const preview = yield* a.kernel.invoke(hostingExport, { resource, to })
    assert.deepStrictEqual(preview._tag === 'Preview' ? preview.redacted : undefined, [{ rule: 'pattern:test-key', values: 2 }])
    assert.include(preview._tag === 'Preview' ? preview.hint : '', '2 value(s) will be redacted')
    const moved = yield* a.kernel.invoke(hostingExport, { resource, to, confirm: true, unredacted: true })
    assert.deepStrictEqual(moved._tag === 'Exported' ? moved.redacted : undefined, [])
    const content = JSON.stringify((yield* c.kernel.invoke(messagesList, { thread: resource })).messages)
    assert.include(content, 'sk-test-abc123')
  }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
)
