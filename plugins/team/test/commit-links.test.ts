import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, type Plugin } from '@maocode/kernel'
import { configResolve, type ResolvedSetting } from '@maocode/runtime-contracts/config-resolve'
import { workspacesCreate, workspacesIntegrate, workspacesSnapshot } from '@maocode/workspace-jj/contracts'
import { ConfigProvider, Effect, FileSystem, Schema } from 'effect'
import { CommitLinks } from '../src/commit-links.ts'
import { noTrailersRequested, threadTrailerKey } from '../src/settings.ts'
import { initRepo, makeTeamKernel, services } from './harness.ts'

/** A stand-in for the config plugin's `config.resolve`: the real contract, one value, so no storage boots here. */
const resolveAs = (value: Schema.Json): Plugin<never> =>
  definePlugin({
    id: 'config-stand-in',
    version: '1.0.0',
    operations: [configResolve],
    setup: Effect.succeed([
      contribute(configResolve).impl({
        name: 'fixture',
        run: input => Effect.succeed({ key: input.key, value, source: 'installation', apply: 'live', threadScoped: true } satisfies ResolvedSetting),
      }),
    ]),
  })

const threadLink = (did: string, thread: string) => `mao://${did.slice('did:key:'.length)}/thread/${thread}`
const trailerLine = (did: string, thread: string) => `${threadTrailerKey}: ${threadLink(did, thread)}`

/** How many lines of the description carry this trailer: stamped twice would show two. */
const occurrences = (description: string, line: string) => description.split('\n').filter(candidate => candidate.trim() === line).length

describe('commit links', () => {
  it.live(
    'a snapshot and an integrate stamp one Maocode-Thread trailer, and integrating again rewrites nothing',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const repo = yield* initRepo
        const { root } = repo
        const { kernel, did } = yield* makeTeamKernel({ workspaces: true })
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root })
        yield* fs.writeFileString(`${workspace.path}/work.txt`, 'thread work\n')

        const snapshot = yield* kernel.invoke(workspacesSnapshot, { thread: 't1', message: 'thread work' })
        const line = trailerLine(did, 't1')
        assert.strictEqual(occurrences(yield* repo.description(snapshot.changeId), line), 1, 'snapshot')
        assert.include(yield* repo.description(snapshot.changeId), 'thread work')

        const integrated = yield* kernel.invoke(workspacesIntegrate, { thread: 't1' })
        assert.isTrue(integrated.baseAdvanced)
        // The change id survives the rebase: the revision main now points at is the one the snapshot described.
        assert.strictEqual(occurrences(yield* repo.description(snapshot.changeId), line), 1, 'integrate')

        // A second integrate over the same revision keeps exactly one trailer: the message already carries it.
        const again = yield* kernel.invoke(workspacesIntegrate, { thread: 't1' })
        assert.isTrue(again.upToDate)
        assert.strictEqual(occurrences(yield* repo.description(snapshot.changeId), line), 1, 'reintegrate')
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'team.commitTrailers off means no trailer at all',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const repo = yield* initRepo
        const { root } = repo
        const { kernel } = yield* makeTeamKernel({ workspaces: true, extraPlugins: [resolveAs(false)] })
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root })
        yield* fs.writeFileString(`${workspace.path}/work.txt`, 'thread work\n')

        const snapshot = yield* kernel.invoke(workspacesSnapshot, { thread: 't1', message: 'thread work' })
        const description = yield* repo.description(snapshot.changeId)
        assert.strictEqual(description.trim(), 'thread work')
        assert.notInclude(description, threadTrailerKey)
      }).pipe(Effect.provide(services)),
    30_000,
  )

  it.live(
    'NOTRECODE_NO_TRAILERS=1 turns the trailer off for one shell, whatever the setting says',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const repo = yield* initRepo
        const { root } = repo
        const { kernel } = yield* makeTeamKernel({ workspaces: true })
        const workspace = yield* kernel.invoke(workspacesCreate, { thread: 't1', project: root })
        yield* fs.writeFileString(`${workspace.path}/work.txt`, 'thread work\n')

        const snapshot = yield* kernel.invoke(workspacesSnapshot, { thread: 't1', message: 'thread work' })
        assert.notInclude(yield* repo.description(snapshot.changeId), threadTrailerKey)
      }).pipe(Effect.provide(services), Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: { NOTRECODE_NO_TRAILERS: '1' } }))),
    30_000,
  )

  it('the env var reads as off only for 1 or true, and a caller’s own trailer under the same key is replaced', () => {
    assert.isTrue(noTrailersRequested('1'))
    assert.isTrue(noTrailersRequested('TRUE'))
    assert.isFalse(noTrailersRequested(undefined))
    assert.isFalse(noTrailersRequested(''))
    assert.isFalse(noTrailersRequested('0'))
    const owner = 'did:key:z6Mkowner'
    const input = {
      thread: 't1',
      message: 'thread work',
      trailers: [
        { key: 'Maocode-Thread', value: 'mao://stale/thread/other' },
        { key: 'Co-authored-by', value: 'someone' },
      ],
    }
    const prepared = CommitLinks.withTrailer({ input, owner })
    assert.deepStrictEqual(prepared.trailers, [
      { key: 'Co-authored-by', value: 'someone' },
      { key: threadTrailerKey, value: threadLink(owner, 't1') },
    ])
  })
})
