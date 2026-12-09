import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { writeDshHome } from '../../../plugins/sessions/test/dsh-fixtures.ts'
import { writeFixtureHome } from '../../../plugins/sessions/test/fixtures.ts'
import { recordOutput, runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

describe('mao sessions', () => {
  live(
    'sources start disabled; enable, index, search, show and import work on the fixture home',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* writeFixtureHome(dirs.home)
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const replace = [
          [dirs.home, '<home>'],
          [dirs.project, '<project>'],
        ] as const

        const before = yield* mao(['sessions', 'sources'])
        assert.isTrue(before.success, before.output)
        assert.match(before.stdout, /^claude\tdisabled\t0 sessions\tnever indexed$/m)
        assert.match(before.stdout, /^maocode\tenabled\t/m)

        for (const source of ['claude', 'codex', 'opencode', 'pi']) assert.isTrue((yield* mao(['sessions', 'enable', source])).success)
        const indexed = yield* mao(['sessions', 'index'])
        assert.include(indexed.stdout, 'scanned 4 · indexed 4 · unchanged 0 · removed 0 · unsupported 1 · failed 0')
        const again = yield* mao(['sessions', 'index'])
        assert.include(again.stdout, 'scanned 4 · indexed 0 · unchanged 4')

        const search = yield* mao(['sessions', 'search', 'login cookie'])
        assert.match(search.stdout, /^claude:claude-1\t.*\tFlaky login$/m)
        assert.isBelow(search.stdout.indexOf('claude:claude-1'), search.stdout.indexOf('codex:codex-1'))

        const show = yield* mao(['sessions', 'show', 'claude:claude-1'])
        assert.include(show.stdout, '[REDACTED:api-key]')
        assert.notInclude(show.stdout, 'sk-ant-abcdefghij')

        const imported = yield* mao(['sessions', 'import', 'codex:codex-1'])
        assert.match(imported.stdout, /^imported codex:codex-1 as thread \S+: Add rate limiting to the login endpoint$/m)

        const json = yield* mao(['sessions', 'search', 'rollbacks', '--json'])
        assert.strictEqual(JSON.parse(json.stdout).hits[0].session.id, 'pi:pi-1')

        yield* recordOutput({ name: 'sessions-sources', command: 'mao sessions sources', text: before.output, replace })
        yield* recordOutput({ name: 'sessions-index', command: 'mao sessions index', text: indexed.output, replace })
        yield* recordOutput({ name: 'sessions-search', command: "mao sessions search 'login cookie'", text: search.output, replace })
        yield* recordOutput({ name: 'sessions-show', command: 'mao sessions show claude:claude-1', text: show.output, replace })
        const threadId = /as thread (\S+):/u.exec(imported.stdout)?.[1] ?? '<thread>'
        yield* recordOutput({
          name: 'sessions-import',
          command: 'mao sessions import codex:codex-1',
          text: imported.output,
          replace: [...replace, [threadId, '<thread>']],
        })
      }),
    20_000,
  )

  live(
    'a thread made now is searchable by its title, and an empty search names the index command',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const replace = [
          [dirs.home, '<home>'],
          [dirs.project, '<project>'],
        ] as const
        // Nothing is indexed here: the empty state says what to run, in the words the person types.
        const empty = yield* mao(['sessions', 'search', 'nothing-ever-indexed'])
        assert.isTrue(empty.success, empty.output)
        assert.include(empty.stdout, 'mao sessions index')
        // A thread created a moment ago is in the archive: its title is searchable with no index pass.
        const created = yield* mao(['threads', 'new', 'Sticky scroll headers', '--json'])
        assert.isTrue(created.success, created.output)
        const found = yield* mao(['sessions', 'search', 'sticky scroll'])
        assert.match(found.stdout, /^maocode:\S+\t.*\tSticky scroll headers$/m)
        yield* recordOutput({ name: 'sessions-search-empty', command: "mao sessions search 'nothing-ever-indexed'", text: empty.output, replace })
        yield* recordOutput({ name: 'sessions-search-new-thread', command: "mao sessions search 'sticky scroll'", text: found.output, replace })
      }),
    // Three CLI calls, each booting its own kernel, on a host other suites share: 20 s is tight under load.
    60_000,
  )

  live(
    'dsh-list and dsh-get read DSH’s own sessions once sessions.dshLive is on, and name the setting while it is off',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* writeDshHome(dirs.home)
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const replace = [
          [dirs.home, '<home>'],
          [dirs.project, '<project>'],
        ] as const
        assert.isTrue((yield* mao(['plugins', 'enable', 'sessions'])).success)
        const off = yield* mao(['sessions', 'dsh-list'])
        assert.isFalse(off.success)
        assert.include(off.failure?.hint ?? '', 'mao config set sessions.dshLive true')

        assert.isTrue((yield* mao(['config', 'set', 'sessions.dshLive', 'true'])).success)
        const listed = yield* mao(['sessions', 'dsh-list'])
        assert.isTrue(listed.success, listed.output)
        assert.match(listed.stdout, /^dsh:session-fixture-1\t.*\tworking · List the files$/m)
        assert.isBelow(listed.stdout.indexOf('dsh:session-fixture-1'), listed.stdout.indexOf('dsh:session-fixture-2'))
        assert.notInclude(listed.stdout, 'a subagent', 'subagent sessions stay under their parent')
        const one = yield* mao(['sessions', 'dsh-get', 'dsh:session-fixture-1'])
        assert.include(one.stdout, 'http://127.0.0.1:3080/?thread=session-fixture-1')

        yield* recordOutput({ name: 'sessions-dsh-list', command: 'mao sessions dsh-list', text: listed.output, replace })
        yield* recordOutput({ name: 'sessions-dsh-get', command: 'mao sessions dsh-get dsh:session-fixture-1', text: one.output, replace })
      }),
    20_000,
  )
})
