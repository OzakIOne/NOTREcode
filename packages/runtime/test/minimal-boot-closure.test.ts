import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { profileSets } from '../src/profile-sets.ts'
import { distributionBuiltins } from '../src/index.ts'

const Closure = Schema.fromJsonString(
  Schema.Struct({
    builtins: Schema.Array(Schema.String),
    loaded: Schema.Array(Schema.Struct({ url: Schema.String, from: Schema.String })),
  }),
)

/** The people built-ins' own packages (D95): a solo boot evaluates none of their code. */
const peoplePackages = ['members', 'invites', 'comments', 'presence', 'multiplayer', 'share-links', 'team']

/**
 * What a solo boot may still read of a people package: the entry the catalog lists (`builtin.ts`) and the settings it
 * validates a config against (`settings.ts`, `config.ts`). Declarations, read so Settings and `notre config` can describe a
 * plugin that is off; nothing in them runs, stores or listens.
 */
const declarations = new Set(['builtin.ts', 'settings.ts', 'config.ts'])

/** The source files of `packages` a boot evaluated that are neither declarations nor `allowed`, each with the file that imported it. */
const codeOf =
  (packages: ReadonlyArray<string>, allowed: ReadonlyArray<string> = []) =>
  (loaded: ReadonlyArray<{ readonly url: string; readonly from: string }>) =>
    loaded.flatMap(({ url, from }) => {
      const match = /\/plugins\/([^/]+)\/src\/(.+)$/u.exec(url)
      const file = `${match?.[1]}/src/${match?.[2]}`
      if (match === null || !packages.includes(match[1] ?? '') || declarations.has(match[2] ?? '') || allowed.includes(file)) return []
      return [`${file} (imported by ${from.replace(/^.*\/(plugins|packages)\//u, '$1/')})`]
    })

const peopleCode = codeOf(peoplePackages)

/**
 * The connection built-ins, and the files of theirs a boot reads while they are off:
 * one, a declaration. The center registers the notification kinds of every entry,
 * on or off (`installedNotificationKinds`), so Notification rules lists them; only a people entry waits until it is on.
 */
const connectionPackages = ['relay', 'server-clients', 'participants', 'presence']
const connectionCode = codeOf(connectionPackages, ['server-clients/src/notification.ts'])

/** Boots the runtime on `home` in a process of its own, under the probe that lists every module it evaluates. */
const bootClosure = (home: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const probe = path.join(import.meta.dirname, 'boot-closure-probe.ts')
      const child = yield* spawner.spawn(
        ChildProcess.make('node', [probe, home], { cwd: path.join(import.meta.dirname, '..'), extendEnv: true, stdin: 'ignore' }),
      )
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )
      assert.strictEqual(Number(exitCode), 0, `the probe failed: ${stderr}`)
      const line = stdout.split('\n').find(each => each.startsWith('boot-closure\t'))
      assert.isDefined(line, `the probe printed no boot-closure line: ${stdout}`)
      return yield* Schema.decodeUnknownEffect(Closure)(line?.slice('boot-closure\t'.length))
    }),
  )

// Two runtime boots side by side, each in a fresh node process: tens of seconds on a loaded machine.
const boots = 120_000

/**
 * The solo boot closure (multiplayer M55, plans/work/solo-and-team.md gate 2): a home nobody shares loads no people
 * built-in, and must not evaluate their code either, since "solo costs nothing" is about what runs, not only what is
 * listed. The probe records every module Node evaluated; a people package may only have its declarations read. A home
 * that shares is the control: the same probe sees the members plugin's own code, so the solo answer is not an empty trace.
 */
describe('a solo boot evaluates no people module', () => {
  it.live(
    'a fresh home loads web-auth and agent-mail but no module of members, invites, comments, presence, multiplayer, share links or team past its declaration',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-boot-closure-' })
        const solo = path.join(root, 'solo')
        yield* fs.makeDirectory(solo, { recursive: true })

        const shared = path.join(root, 'shared')
        yield* fs.makeDirectory(shared, { recursive: true })
        yield* fs.writeFileString(path.join(shared, 'config.json'), JSON.stringify({ sharing: true }))

        // Two homes, two processes: nothing in one boot waits on the other.
        const [closure, control] = yield* Effect.all([bootClosure(solo), bootClosure(shared)], { concurrency: 2 })
        const sets = profileSets(yield* distributionBuiltins())
        for (const id of sets.solo) assert.notInclude(closure.builtins, id, `solo leaves ${id} off`)
        // What the team set says it turns on is news to a solo home: nothing a solo boot already loads (M55 review).
        for (const id of sets.team) assert.notInclude(closure.builtins, id, `team lists ${id}, which solo already loads`)
        // D137: sign-in and agent mail serve one person too, so they stay in the solo set; loading them reaches no people code.
        assert.includeMembers([...closure.builtins], ['web-auth', 'agent-mail'])
        assert.deepStrictEqual(peopleCode(closure.loaded), [], 'a solo boot evaluated people code')

        assert.includeMembers([...control.builtins], ['members', 'invites', 'comments'])
        assert.isTrue(
          peopleCode(control.loaded).some(each => each.startsWith('members/src/plugin.ts')),
          'the probe sees people code once the home shares',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})

/**
 * Turning a built-in off costs its declaration and nothing else: its settings schema is read so a config that names it
 * still validates, its code is not. Planted fault: a static `import { makeServerClientsPlugin } from './plugin.ts'` in
 * `plugins/server-clients/src/builtin.ts` loads the plugin on every boot, on or off.
 */
describe('a boot with the connection built-ins off evaluates none of their code', () => {
  it.live(
    'relay, server-clients, participants and presence off leave only their declarations',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-boot-closure-' })
        const off = path.join(root, 'off')
        yield* fs.makeDirectory(off, { recursive: true })
        const builtin = Object.fromEntries(connectionPackages.map(id => [id, { enabled: false }]))
        yield* fs.writeFileString(path.join(off, 'config.json'), JSON.stringify({ plugins: { builtin } }))

        const closure = yield* bootClosure(off)
        for (const id of connectionPackages) assert.notInclude(closure.builtins, id)
        assert.deepStrictEqual(connectionCode(closure.loaded), [], 'a boot evaluated code of a built-in that is off')

        const on = path.join(root, 'on')
        yield* fs.makeDirectory(on, { recursive: true })
        const control = yield* bootClosure(on)
        assert.includeMembers([...control.builtins], ['server-clients', 'participants'])
        assert.isTrue(
          connectionCode(control.loaded).some(each => each.startsWith('server-clients/src/plugin.ts')),
          'the probe sees their code once they are on',
        )
        const peerClient = control.loaded.filter(({ url }) => /\/plugins\/relay\/src\/peer(?:-client)?\.ts$/u.test(url))
        assert.deepStrictEqual(peerClient, [], 'a boot without federation evaluated the client that reaches peers through a relay')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
