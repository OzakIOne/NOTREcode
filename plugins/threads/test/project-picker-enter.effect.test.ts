// @vitest-environment happy-dom
import { HtmlPlay } from '@effect/ui/html/testing'
import { Locator, TestHost } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Deferred, Effect, flow, Schema, Stream } from 'effect'
import { ProjectPicker } from '../src/ui/project-picker.ts'

const folder = (name: string) => ({ name, path: `/h/dev/${name}`, repository: true })
const listing = (directory: string, folders: ReadonlyArray<ReturnType<typeof folder>>) => ({
  directory,
  parent: '/h',
  home: '/h',
  filter: '',
  folders: [...folders],
  truncated: false,
})

/** A server whose `~/dev/acme-app/` is read only once `opened` is done; it records what it is asked to read and to add. */
const server = (opened: Deferred.Deferred<void>, added: Array<unknown>, read: Array<string>): KernelClient['Service'] => ({
  participant: { id: 'local', kind: 'human' },
  invoke: (operation, input) => {
    const asked = JSON.stringify(input)
    const answer = flow(Schema.decodeUnknownEffect(operation.output), Effect.orDie)
    if (operation.id === 'projects.list') return answer({ projects: [] })
    if (operation.id === 'projects.browse') {
      read.push(asked)
      return asked.includes('acme-app/')
        ? Deferred.await(opened).pipe(Effect.andThen(answer(listing('/h/dev/acme-app', []))))
        : answer(listing('/h/dev', [folder('acme-app'), folder('notes')]))
    }
    added.push(input)
    return Effect.never
  },
  invokeById: () => Effect.succeed({ project: '/h/srv' }),
  stream: operation => Stream.die(`no ${operation.id} in this test`),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

/**
 * 2026-12-27: Enter opens the folder a typed name matches and Enter again takes it. When the key came up before the
 * folder was read, the list was empty for that moment, the kit dropped its highlight, and the second Enter did nothing. The folder now stays listed.
 */
describe('the folder picker’s Enter, Enter', () => {
  it.effect('takes the folder it opened, also when the first key comes up before that folder is read', () =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>()
      const added: Array<unknown> = []
      const read: Array<string> = []
      const play = yield* HtmlPlay.make(ProjectPicker, { id: 'add-project', mode: 'add', project: '', threadId: '' }).pipe(
        Effect.provide(TestHost.layer()),
        Effect.provideService(KernelClient, server(opened, added, read)),
      )
      const field = Locator.attr('id', 'add-project-search')
      const row = Locator.attr('data-folder-option', 'open:/h/dev/acme-app')
      yield* play.click(Locator.attr('id', 'add-project-trigger'))
      yield* play.type(field, '~/dev/acme')
      yield* play.expect(row).toHaveAttribute('data-highlighted', '')
      yield* play.keydown(field, 'Enter')
      // Not before the folder is read: the row names it and offers nothing yet, so a second Enter now takes nothing.
      yield* play.expect(row).toHaveText('~/dev/acme-app')
      const before = [...read]
      yield* play.keydown(field, 'Enter')
      assert.deepStrictEqual(added, [])
      // Nor did it go to another row: nothing else was opened, and the field, the row and its highlight are as they were.
      assert.deepStrictEqual(read, before)
      yield* play.expect(field).toHaveValue('~/dev/acme-app/')
      yield* play.expect(row).toHaveText('~/dev/acme-app')
      yield* play.expect(row).toHaveAttribute('data-highlighted', '')
      yield* play.fire(field, 'keyup', { key: 'Enter' })
      yield* play.expectIgnored()
      yield* Deferred.succeed(opened, undefined)
      yield* play.expect(row).toHaveText('Add ~/dev/acme-app')
      yield* play.keydown(field, 'Enter')
      assert.deepStrictEqual(added, [{ path: '/h/dev/acme-app' }])
    }),
  )
})
