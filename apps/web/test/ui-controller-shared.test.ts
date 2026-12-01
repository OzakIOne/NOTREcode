// @vitest-environment happy-dom
import { type DraftEvent, type DraftSummary, draftsWatch, draftsUpdate } from '@maocode/drafts/contracts'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry } from '@maocode/docklayout/ui/body'
import { Deferred, Effect, Queue, Schema, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import * as Y from 'yjs'
import type { ModelContextTool } from '@maocode/webmcp/bridge'
import { callPageTool } from '../src/web/page-agent.ts'
import { pageActions } from '../src/web/shell-actions.ts'
import { type ShellBodyRequirements, ShellLayout } from '../src/web/shell/shell-layout.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { makeShellActions, makeShellUpdate } from '../src/web/shell/shell-update.ts'
import { WebCommands } from '../src/web/ui-control/commands.ts'
import type { WebUiBinding } from '../src/web/ui-control/controller.ts'
import { bindDraft, type DraftClient, type DraftSyncEvent } from '../src/web/views/draft-sync.ts'

/**
 * One page, one command log, one lifetime (web-6): the palette, a key and a WebMCP call run through the same controller,
 * so a driver reads one log; and work a binding started stops with the binding, so a field that left the page never
 * reports again.
 */

/** The draft this test binds: a UUID, the shape every draft id has. */
const draftId = '3f1c8d2a-0000-4000-8000-000000000001'

/** One shared draft's metadata, as the store answers it. */
const summary = (characters: number): DraftSummary => ({
  id: draftId,
  title: 'Parser plan',
  thread: null,
  message: null,
  owner: null,
  project: null,
  createdBy: 'web-dev',
  createdAt: 1,
  updatedAt: 2,
  characters,
  seq: 1,
  compactedThrough: 0,
})

/**
 * A draft transport for this test: no socket. `stream` answers `drafts.watch` from the events the test offers, `invoke`
 * answers `drafts.update` from the gate the test holds open. Every answer is decoded through the operation's own output
 * Schema, so a fixture that drifts from the contract fails here instead of passing.
 */
const draftTransport = (options: { readonly events: Queue.Queue<unknown>; readonly update: () => Effect.Effect<unknown> }): DraftClient => ({
  invoke: (operation, _input) =>
    operation.id === draftsUpdate.id
      ? options.update().pipe(
          Effect.flatMap(answer => Schema.decodeUnknownEffect(operation.output)(answer)),
          Effect.orDie,
        )
      : Effect.die(`this test answers no operation but drafts.update, not ${operation.id}`),
  stream: (operation, _input) =>
    operation.id === draftsWatch.id
      ? Stream.fromQueue(options.events).pipe(
          Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event)),
          Stream.orDie,
        )
      : Stream.die(`this test follows no stream but drafts.watch, not ${operation.id}`),
})

/** A Snapshot for a field that has not been typed in yet: an empty Yjs state, base64, as `drafts.watch` sends it. */
const emptySnapshot = (): DraftEvent => ({
  _tag: 'Snapshot',
  draft: summary(0),
  text: '',
  state: Base64.encode(Y.encodeStateAsUpdate(new Y.Doc())),
  seq: 1,
})

describe('web: one page controller, one binding lifetime', () => {
  it.effect('a draft binding that closed reports nothing when its in-flight update answers', () =>
    Effect.gen(function* () {
      const field = document.createElement('textarea')
      document.body.append(field)
      const events = yield* Queue.unbounded<unknown>()
      const reported = yield* Queue.unbounded<DraftSyncEvent>()
      const gate = yield* Deferred.make<void>()
      const answered = yield* Deferred.make<void>()
      const emitted: DraftSyncEvent[] = []
      const client = draftTransport({
        events,
        update: () => Deferred.await(gate).pipe(Effect.ensuring(Deferred.succeed(answered, undefined)), Effect.as({ draft: summary(5), seq: 2, compacted: 0 })),
      })
      const report = (event: DraftSyncEvent) => {
        emitted.push(event)
        Queue.offerUnsafe(reported, event)
      }
      // The field's mount, which closes when the composer or the draft panel leaves the page.
      let closedAt = 0
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.forkScoped(bindDraft({ client, draftId, field, titleField: null, emit: report }))
          // The snapshot lands, so the field is live and typing is an edit of the shared draft.
          yield* Queue.offer(events, emptySnapshot())
          assert.strictEqual((yield* Queue.take(reported))._tag, 'Synced')
          assert.isFalse(field.readOnly)
          // One edit, whose request the transport holds open: the binding is now mid-update.
          field.value = 'typed'
          field.dispatchEvent(new Event('input'))
          assert.deepEqual(
            emitted.map(event => event._tag),
            ['Synced', 'Saving'],
            'the binding reports the snapshot and the save it started',
          )
          closedAt = emitted.length
        }),
      )

      yield* Deferred.succeed(gate, undefined)
      yield* Deferred.await(answered)

      assert.deepEqual(emitted.slice(closedAt), [], 'a closed binding reports nothing, not even the answer it was waiting for')
      field.remove()
    }),
  )
})

const registry = createRegistry<ShellBodyRequirements>()
ShellLayout.registerKinds(registry)

/** The page under test: the real shell update, its own page controller, and one Model the commands move. */
const shellPage = () =>
  Effect.gen(function* () {
    const shellActions = makeShellActions(Effect.succeed(pageActions))
    yield* shellActions.load
    const shell = makeShellUpdate({ registry, shellActions })
    let model: ShellModel = shell.init('').model
    const binding: WebUiBinding = {
      model: () => model,
      url: () => 'http://127.0.0.1:7340/',
      dispatch: messages => Effect.sync(() => messages.forEach(message => (model = shell.update(model, message).model))),
    }
    const run = (command: { readonly id: string; readonly input: Schema.Json }) => {
      model = shell.update(model, ShellMessage.PaletteCommandRan({ command })).model
    }
    return { shell, binding, run, model: () => model }
  })

describe('web: one page controller, one log', () => {
  it.effect('a palette row, another row and a WebMCP call are one log and one revision', () =>
    Effect.gen(function* () {
      const page = yield* shellPage()
      // Two rows a person ran, the way the palette runs them: the shell's own update applies them in place.
      page.run({ id: WebCommands.id('settings.open'), input: {} })
      page.run({ id: WebCommands.id('palette.open'), input: {} })
      const controller = page.shell.webUi()
      if (controller === undefined) assert.fail('a palette row ran without the page it belongs to')
      const afterRows = yield* controller.records()
      assert.deepEqual(
        afterRows.map(record => [record.id, record.caller._tag, record.outcome, record.revisionAfter, record.refused ?? '']),
        [
          ['page.settings.open', 'human', 'applied', 1, ''],
          ['page.palette.open', 'human', 'applied', 2, ''],
        ],
        'each row is one record, and the page revision follows the rows',
      )

      // An agent's `page.*` call, through the same page: one more record, the next revision.
      yield* controller.run({ binding: page.binding, id: WebCommands.id('overlays.dismiss'), input: {}, caller: { _tag: 'agent', name: 'webmcp' } })
      const records = yield* controller.records()
      assert.deepEqual(
        records.map(record => [record.id, record.caller._tag, record.revisionBefore, record.revisionAfter]),
        [
          ['page.settings.open', 'human', 0, 1],
          ['page.palette.open', 'human', 1, 2],
          ['page.overlays.dismiss', 'agent', 2, 3],
        ],
        'the palette and WebMCP write the same log: an agent reads the rows a person ran',
      )
      assert.strictEqual(controller.frame(page.binding).revision, 3)
    }),
  )

  it.effect('a page tool that throws answers a refusal that names it and the next step', () =>
    Effect.gen(function* () {
      const tool: ModelContextTool = {
        name: 'page.explode',
        description: 'A page tool whose own code throws.',
        execute: () => Promise.reject(new Error('the page tool threw')),
      }
      const answer = yield* callPageTool({ tool, input: {} })
      assert.strictEqual(answer._tag, 'Refused')
      const message = answer._tag === 'Refused' ? answer.message : ''
      assert.match(message, /page\.explode/u, 'the refusal names the tool')
      assert.match(message, /failed in the page/u, 'the refusal keeps what happened')
      assert.match(message, /reload the page/u, 'the refusal names the next step')
    }),
  )
})
