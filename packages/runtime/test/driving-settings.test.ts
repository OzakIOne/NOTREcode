import { assert, describe, it } from '@effect/vitest'
import { TrustError } from '@notrecode/runtime-contracts/services'
import { Effect, FileSystem, Path } from 'effect'
import { makeDrivingSettings } from '../src/driving-settings.ts'
import { type ApprovalMode, mergeConfig } from '../src/index.ts'
import { platform, scratch } from './harness.ts'

const join = (...segments: ReadonlyArray<string>) => segments.join('/')
const resolve = (base: string, target: string) => (target.startsWith('/') ? target : `${base}/${target}`)

type ProjectFile = Parameters<typeof mergeConfig>[0]['projectFile'] | undefined

/** What a server booted in `project` says about `other`, whose `.notrecode/config.json` holds `file`. */
const read = (options: {
  readonly file: ProjectFile
  /** What the server's own project file holds. */
  readonly booted?: ProjectFile
  /** The approval mode of the installation; `full-access` unless a test says otherwise. */
  readonly installation?: ApprovalMode
  /** The approval mode of a profile a person assigned to the server's own project, or to the other one. */
  readonly assigned?: { readonly booted?: ApprovalMode; readonly other?: ApprovalMode }
  readonly status?: 'trusted' | 'untrusted' | 'changed'
  readonly plugins?: ReadonlyArray<string>
  readonly hooks?: ReadonlyArray<string>
  readonly trustFails?: boolean
  readonly same?: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dirs = yield* scratch
    const other = path.join(path.dirname(dirs.project), 'other')
    yield* fs.makeDirectory(other)
    const configOf = (project: string, projectFile: ProjectFile, assigned?: ApprovalMode) =>
      mergeConfig({
        homeSettings: new Map(),
        home: dirs.home,
        project,
        join,
        resolve,
        installation: {
          approvals: { mode: assigned ?? options.installation ?? 'full-access' },
          plugins: { builtin: { tools: { config: { sandbox: { mode: 'off' }, readRoots: ['/a'] } } } },
        },
        projectFile: projectFile ?? {},
      })
    const driving = yield* makeDrivingSettings({
      project: dirs.project,
      current: Effect.succeed({
        file: configOf(dirs.project, options.booted, options.assigned?.booted),
        installationOnly: configOf(dirs.project, undefined),
        profiled: [...(options.assigned?.booted === undefined ? [] : [dirs.project]), ...(options.assigned?.other === undefined ? [] : [other])],
      }),
      trust: project =>
        options.trustFails === true
          ? Effect.fail(new TrustError({ reason: `${project}/.notrecode holds 513 files, above the 512-file limit`, hint: 'Remove generated files.' }))
          : Effect.succeed({
              project,
              status: options.status ?? 'trusted',
              source: 'default',
              fingerprint: 'f',
              trustedFingerprint: null,
              reaskOnChange: true,
              loads: {
                config: options.file === undefined ? null : { path: `${project}/.notrecode/config.json`, keys: [] },
                files: [],
                large: [],
                plugins: options.plugins ?? [],
                directories: [],
                hooks: options.hooks ?? [],
              },
              hint: null,
            }),
      load: project => Effect.succeed(configOf(project, options.file, options.assigned?.other)),
    })

    const project = options.same === true ? dirs.project : other

    return { differs: yield* driving.differs({ project }), trusted: yield* driving.trusted(project) }
  }).pipe(Effect.scoped, Effect.provide(platform))

const asked = (options: Parameters<typeof read>[0]) => Effect.map(read(options), ({ differs }) => differs)
const why = (options: Parameters<typeof asked>[0]) => Effect.map(asked(options), difference => difference?.why)

describe('whether a process applies the settings of another project', () => {
  it.effect('it does when that project sets nothing, says the same, or is its own', () =>
    Effect.gen(function* () {
      assert.isUndefined(yield* asked({ file: undefined }))
      assert.isUndefined(yield* asked({ file: { approvals: { mode: 'full-access' } } }))
      // The same tool settings, written in another order.
      assert.isUndefined(yield* asked({ file: { plugins: { builtin: { tools: { config: { readRoots: ['/a'], sandbox: { mode: 'off' } } } } } } }))
      assert.isUndefined(yield* asked({ file: { approvals: { mode: 'ask' } }, same: true }))
      // Hooks of a project nobody trusts load nowhere.
      assert.isUndefined(yield* asked({ file: undefined, status: 'untrusted', hooks: ['.claude/settings.json'] }))
    }),
  )

  it.effect('it does not when approvals, a tool setting, trust or project code differ, or the check fails', () =>
    Effect.gen(function* () {
      assert.include(yield* why({ file: { approvals: { mode: 'ask' } } }), 'approvals.mode')
      assert.include(
        yield* why({ file: { plugins: { builtin: { tools: { config: { sandbox: { mode: 'enforce' }, readRoots: ['/a'] } } } } } }),
        'plugins.builtin.tools',
      )
      assert.include(yield* why({ file: { approvals: { mode: 'ask' } }, status: 'untrusted' }), 'not trusted')
      assert.include(yield* why({ file: { approvals: { mode: 'full-access' } }, status: 'changed' }), 'not trusted')
      assert.include(yield* why({ file: undefined, plugins: ['guard.ts'] }), 'plugins or hooks')
      assert.include(yield* why({ file: undefined, hooks: ['.claude/settings.json'] }), 'plugins or hooks')
      const unread = yield* asked({ file: undefined, trustFails: true })
      assert.isTrue(unread?.unread)
      assert.isFalse(unread?.untrusted)
      assert.match(unread?.why ?? '', /^its settings could not be read: .* holds 513 files, above the 512-file limit\. Remove generated files\.$/u)
      assert.deepInclude(yield* asked({ file: { approvals: { mode: 'ask' } } }), { unread: false, untrusted: false })
      assert.deepInclude(yield* asked({ file: { approvals: { mode: 'ask' } }, status: 'untrusted' }), { unread: false, untrusted: true })
    }),
  )

  it.effect('it does not when its own project changes a tool setting and the other sets nothing', () =>
    Effect.gen(function* () {
      const looser: ProjectFile = { plugins: { builtin: { tools: { config: { sandbox: { mode: 'off' }, readRoots: ['/a', '/secret-folder'] } } } } }
      const difference = yield* asked({ file: undefined, booted: looser })
      assert.isFalse(difference?.unread)
      assert.match(difference?.why ?? '', /^it runs with plugins\.builtin\.tools from .*\/project, which .*\/other does not set$/u)
      assert.notInclude(difference?.why ?? '', 'secret-folder', 'the setting is named, never its value')
      // Hooks nobody trusts load nowhere, so that project sets nothing either.
      assert.include(yield* why({ file: undefined, status: 'untrusted', hooks: ['.claude/settings.json'], booted: looser }), 'plugins.builtin.tools')
      // Its own runs, a project that says the same, and a project file that only asks more often change nothing.
      assert.isUndefined(yield* asked({ file: undefined, booted: looser, same: true }))
      assert.isUndefined(yield* asked({ file: looser, booted: looser }))
      assert.isUndefined(yield* asked({ file: undefined, booted: { approvals: { mode: 'ask' } } }))
    }),
  )

  it.effect('it does not when a profile assigned to one of the two projects changes the approval mode', () =>
    Effect.gen(function* () {
      const looser = yield* asked({ file: undefined, installation: 'ask', assigned: { booted: 'full-access' } })
      assert.isFalse(looser?.unread)
      assert.match(looser?.why ?? '', /^it runs with approvals\.mode from .*\/project, which .*\/other does not set$/u)
      assert.include(yield* why({ file: undefined, assigned: { other: 'ask' } }), 'approvals.mode differs')
      // A profile that only asks more often holds nothing, nor does one that says what the installation says.
      assert.isUndefined(yield* asked({ file: undefined, assigned: { booted: 'ask' } }))
      assert.isUndefined(yield* asked({ file: undefined, assigned: { other: 'full-access' } }))
    }),
  )

  it.effect('only a project a person trusts as it is now counts as trusted, its own included', () =>
    Effect.gen(function* () {
      const trusted = (options: Parameters<typeof read>[0]) => Effect.map(read(options), answer => answer.trusted)
      assert.isTrue(yield* trusted({ file: { approvals: { mode: 'ask' } } }))
      for (const same of [true, false]) {
        assert.isFalse(yield* trusted({ file: undefined, status: 'untrusted', same }))
        assert.isFalse(yield* trusted({ file: undefined, status: 'changed', same }))
        assert.isFalse(yield* trusted({ file: undefined, trustFails: true, same }))
      }
    }),
  )
})
