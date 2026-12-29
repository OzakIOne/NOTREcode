import { assert, describe, it } from '@effect/vitest'
import { artifactsGet, artifactsPut } from '@notrecode/artifacts/contracts'
import { configGet, configSet } from '@notrecode/config/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Participant } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesSend, threadsAdopt, threadsCreate, threadsExport, threadsGet } from '@notrecode/threads/contracts'
import { Effect, Ref } from 'effect'
import { type SignedBundle, hostingExport, hostingImport } from '../src/contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { startAgentInstallation } from './agent-installation.ts'
import { introduce } from './harness.ts'

const importCaller = (seen: Ref.Ref<Participant | undefined>) =>
  definePlugin({
    id: 'fixture-import-caller',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(hostingImport).around({
        name: 'record-caller',
        wrap: next => (input: SignedBundle) =>
          Effect.gen(function* () {
            yield* Ref.set(seen, (yield* CurrentInvocation).participant)
            return yield* next(input)
          }),
      }),
    ]),
  })

const threadSettingOf = (options: { readonly value: typeof configGet.output.Type }) =>
  options.value.settings.find(setting => setting.source === 'thread')?.value

describe('federation: who may move a thread here', () => {
  it.live(
    'a bundle signed by an owner this installation never accepted a grant from is refused and leaves no thread, setting or attachment',
    () =>
      Effect.gen(function* () {
        const stranger = yield* startAgentInstallation({ name: 'stranger', turns: [], withConfig: true })
        const target = yield* startAgentInstallation({ name: 'target', turns: [], withConfig: true })
        const thread = yield* stranger.kernel.invoke(threadsCreate, { title: 'unannounced' })
        const resource = ResourceIds.of({ owner: stranger.did, thread: thread.id })
        const stored = yield* stranger.kernel.invoke(artifactsPut, { text: 'carried bytes', name: 'notes.txt', thread: thread.id, pinned: true })
        yield* stranger.kernel.invoke(messagesSend, {
          thread: resource,
          parts: [
            { _tag: 'Text', text: 'hello' },
            { _tag: 'AttachmentRef', uri: stored.uri, mediaType: stored.mediaType },
          ],
        })
        yield* stranger.kernel.invoke(configSet, { key: 'agent-loop.defaultModel', value: 'scripted/other', scope: 'thread', thread: thread.id })

        const refused = yield* Effect.flip(
          stranger.kernel.invoke(hostingExport, { resource, to: { installation: target.did, url: target.url }, confirm: true }),
        )
        assert.notStrictEqual(refused._tag, 'HostUnreachable', 'the target answers with a refusal, not silence')

        const lookup = yield* Effect.flip(target.kernel.invoke(threadsGet, { thread: thread.id }))
        assert.strictEqual(lookup._tag, 'ThreadNotFound', 'no thread was adopted')
        const setting = yield* target.kernel.invoke(configGet, { key: 'agent-loop.defaultModel', thread: thread.id, project: null })
        assert.isUndefined(threadSettingOf({ value: setting }), 'no thread setting was written')
        const attachment = yield* Effect.result(target.kernel.invoke(artifactsGet, { id: stored.id }))
        assert.strictEqual(attachment._tag, 'Failure', 'no attachment was stored')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    // Boots two runtime installations (local profile, every built-in, sqlite files) and pushes a bundle between them.
    20_000,
  )

  it.live(
    'a bundle for a thread id this installation already stores is refused before it touches that thread settings',
    () =>
      Effect.gen(function* () {
        const owner = yield* startAgentInstallation({ name: 'owner', turns: [], withConfig: true })
        const target = yield* startAgentInstallation({ name: 'target', turns: [], withConfig: true })
        yield* introduce({ owner, target })
        const local = yield* target.kernel.invoke(threadsCreate, { title: 'already here' })
        yield* target.kernel.invoke(configSet, { key: 'agent-loop.defaultModel', value: 'scripted/mine', scope: 'thread', thread: local.id })
        const document = yield* target.kernel.invoke(threadsExport, { threadId: local.id })
        yield* owner.kernel.invoke(threadsAdopt, { document })
        yield* owner.kernel.invoke(configSet, { key: 'agent-loop.defaultModel', value: 'scripted/other', scope: 'thread', thread: local.id })
        const resource = ResourceIds.of({ owner: owner.did, thread: local.id })

        const refused = yield* Effect.flip(owner.kernel.invoke(hostingExport, { resource, to: { installation: target.did, url: target.url }, confirm: true }))
        assert.notStrictEqual(refused._tag, 'HostUnreachable', 'the target answers with a refusal, not silence')

        const setting = yield* target.kernel.invoke(configGet, { key: 'agent-loop.defaultModel', thread: local.id, project: null })
        assert.strictEqual(threadSettingOf({ value: setting }), 'scripted/mine', 'the stored thread keeps its own settings')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    // Boots two runtime installations and pushes a bundle between them.
    20_000,
  )

  it.live(
    'a peer this installation accepted a grant from still moves its thread here, and the import runs as that peer',
    () =>
      Effect.gen(function* () {
        const seen = yield* Ref.make<Participant | undefined>(undefined)
        const owner = yield* startAgentInstallation({ name: 'owner', turns: [], withConfig: true })
        const target = yield* startAgentInstallation({ name: 'target', turns: [], withConfig: true, plugins: [importCaller(seen)] })
        yield* introduce({ owner, target })
        const thread = yield* owner.kernel.invoke(threadsCreate, { title: 'welcome' })
        const resource = ResourceIds.of({ owner: owner.did, thread: thread.id })
        yield* owner.kernel.invoke(messagesSend, { thread: resource, parts: [{ _tag: 'Text', text: 'move me' }] })
        yield* owner.kernel.invoke(configSet, { key: 'agent-loop.defaultModel', value: 'scripted/other', scope: 'thread', thread: thread.id })

        const moved = yield* owner.kernel.invoke(hostingExport, { resource, to: { installation: target.did, url: target.url }, confirm: true })
        assert.strictEqual(moved._tag, 'Exported')

        const adopted = yield* target.kernel.invoke(threadsGet, { thread: thread.id })
        assert.strictEqual(adopted.id, thread.id)
        const setting = yield* target.kernel.invoke(configGet, { key: 'agent-loop.defaultModel', thread: thread.id, project: null })
        assert.strictEqual(threadSettingOf({ value: setting }), 'scripted/other')
        const caller = yield* Ref.get(seen)
        assert.deepInclude(caller, { id: owner.did, installation: owner.did }, 'the import runs as the signing owner, not as a local person')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    // Boots two runtime installations and moves a thread between them.
    20_000,
  )
})
