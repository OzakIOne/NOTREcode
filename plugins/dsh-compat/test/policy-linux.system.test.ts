import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { dshCompatPlugin, dshImport } from '@maocode/dsh-compat'
import { layerNode } from '@maocode/host'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { confinementFor, type LanguagePluginSpec, makeLanguageHost } from '@maocode/language-host'
import { toolsExposed } from '@maocode/mcp/contracts'
import { Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * DC2: what an imported DSH plugin is confined by on Linux. The language host takes the network and writes on Linux
 * (bubblewrap: a read-only root with the grant's paths bound read-write, no network unless granted) and cannot take
 * forking: this file pins both halves, so the day Linux enforcement grows past them the assertions below say so instead
 * of letting DC2 read as closed. Without a bwrap binary the host falls back to `unshare --user --map-root-user --net`,
 * which takes the network only.
 *
 * The probe script below carries `require('net')` / `require('fs')` on purpose: it measures the OS policy from inside
 * the confined child, the way `plugins/fleet/test/exec.test.ts` does for its own child.
 */

const platform = Layer.mergeAll(NodeServices.layer, layerNode)

const dshfiles = `${globalThis.process.env.HOME ?? ''}/dev/dshfiles/plugins/@dshfiles`
const hasDshfiles = await Effect.runPromise(
  FileSystem.FileSystem.use(fs => fs.exists(`${dshfiles}/policies/dist/index.js`)).pipe(
    Effect.orElseSucceed(() => false),
    Effect.provide(NodeServices.layer),
  ),
)

const noGrant = { read: [], write: [], childProcess: false, net: false, secrets: [], operations: [] }

/** The port and the file the probe attempts: nothing listens on :1, and the path is outside every grant. */
const probePort = 1
const probeTarget = (outside: string) => `${outside}/written-by-the-child.txt`

/** What the child reported: the connect outcome and the write outcome, as it saw them. */
const ProbeOutcome = Schema.Struct({ connect: Schema.String, write: Schema.String })
const RuleRows = Schema.Struct({ rules: Schema.Array(Schema.Struct({ name: Schema.String, tool: Schema.String, reason: Schema.String })) })

/**
 * A program that connects to a port and writes a file outside its grant, run under a confinement prefix. It reports
 * `connected` / `written` when the OS let it, `denied:<code>` when it did not.
 */
const probeScript = (outside: string) =>
  [
    '(async () => {',
    "  const net = require('net');",
    "  const fs = require('fs');",
    '  const connect = await new Promise(resolve => {',
    `    const socket = net.connect({ host: '127.0.0.1', port: ${probePort} }, () => { socket.destroy(); resolve('connected') });`,
    "    socket.on('error', error => resolve(`denied:${error.code}`));",
    '  });',
    '  let write;',
    `  try { fs.writeFileSync(${JSON.stringify(probeTarget(outside))}, 'probe'); write = 'written' } catch (error) { write = \`denied:\${error.code}\` }`,
    '  console.log(JSON.stringify({ connect, write }));',
    '})();',
  ].join('\n')

/** Runs the probe under `prefix` and returns what it reported. */
const probe = (options: { readonly prefix: ReadonlyArray<string>; readonly outside: string }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const [command = globalThis.process.execPath, ...args] = [...options.prefix, globalThis.process.execPath, '-e', probeScript(options.outside)]
    const handle = yield* spawner.spawn(
      ChildProcess.make(command, args, {
        env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
        extendEnv: false,
        forceKillAfter: '1 second',
      }),
    )
    const [stdout] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
      concurrency: 2,
    })
    const line = stdout.split('\n').find(each => each.startsWith('{'))
    assert.isDefined(line, `the probe printed no outcome: ${stdout}`)
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ProbeOutcome))(line ?? '')
  })

const demoNoop = defineOperation({
  id: 'demo.noop',
  kind: 'query',
  description: 'Stands in for a maocode operation this installation serves beside the imported plugin.',
  input: Schema.Struct({}),
  output: Schema.String,
})

/** The base every kernel here serves: `tools.exposed`, which the imported plugin's exposure marks extend. */
const base = definePlugin({
  id: 'demo',
  version: '1.0.0',
  operations: [toolsExposed, demoNoop],
  setup: Effect.succeed([
    contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
    contribute(demoNoop).impl({ name: 'demo', run: () => Effect.succeed('ok') }),
  ]),
})

const Manifest = Schema.Struct({ id: Schema.String, version: Schema.String, command: Schema.Array(Schema.String) })

describe.skipIf(globalThis.process.platform !== 'linux')('an imported DSH plugin on Linux: its network and filesystem policy', () => {
  it.effect('the policy selected for a plugin with no grant takes the network and writes away, and names forks unenforced', () =>
    Effect.gen(function* () {
      const confinement = yield* confinementFor({ platform: 'linux', grant: noGrant })
      // A host that forbids unprivileged user namespaces resolves no prefix at all, and says so with all three unenforced.
      if (confinement.prefix.length === 0) {
        assert.deepStrictEqual([...confinement.enforced], [])
        assert.deepStrictEqual([...confinement.unenforced], ['net', 'write', 'process'])
        return
      }
      // bubblewrap is preferred: a read-only root takes every write the grant does not name, and forks stay undenaable.
      if ((confinement.prefix[0] ?? '').endsWith('/bwrap')) {
        assert.deepStrictEqual([...confinement.enforced], ['net', 'write'])
        assert.deepStrictEqual([...confinement.unenforced], ['process'])
        return
      }
      // Without it, the fallback keeps today's network-only namespace.
      assert.deepStrictEqual([...confinement.prefix], ['/usr/bin/unshare', '--user', '--map-root-user', '--net'])
      assert.deepStrictEqual([...confinement.enforced], ['net'])
      assert.deepStrictEqual([...confinement.unenforced], ['write', 'process'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect(
    'a child under it connects nowhere and cannot write outside every path a grant names',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const outside = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'dsh-policy-outside-' }))
          const confinement = yield* confinementFor({ platform: 'linux', grant: noGrant })
          if (confinement.prefix.length === 0) return
          const outcome = yield* probe({ prefix: confinement.prefix, outside })
          // A network namespace has no route out, so nothing listening or not, the kernel refuses the connect. Which
          // refusal depends on the prefix: `unshare --net` leaves the fresh namespace's loopback down, so the connect
          // never leaves it (ENETUNREACH); bubblewrap brings that loopback up, so the connect finds a loopback with no
          // listener (ECONNREFUSED). Either way nothing outside the namespace is reached.
          const bwrap = (confinement.prefix[0] ?? '').endsWith('/bwrap')
          assert.strictEqual(
            outcome.connect,
            bwrap ? 'denied:ECONNREFUSED' : 'denied:ENETUNREACH',
            `the prefix took no network away: ${JSON.stringify(outcome)}`,
          )
          if (bwrap) {
            // The read-only root is the write boundary now: the create fails on the mount with EROFS.
            assert.strictEqual(outcome.write, 'denied:EROFS', `bubblewrap did not take the write away: ${JSON.stringify(outcome)}`)
            assert.isFalse(yield* fs.exists(probeTarget(outside)))
            return
          }
          // The half the unshare fallback cannot claim: a network namespace takes nothing from the filesystem. Enforcement
          // appearing there would fail here, which is the point: the row moves with the product, not with the prose.
          assert.strictEqual(outcome.write, 'written', `Linux enforces writes without bubblewrap now: ${JSON.stringify(outcome)}`)
          assert.strictEqual(yield* fs.readFileString(probeTarget(outside)), 'probe')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // One `unshare` and Node boot, plus the temporary directory: over the 2 s default.
    20_000,
  )

  describe.skipIf(!hasDshfiles)('a real dshfiles package, imported and served', () => {
    it.live(
      'runs through the language host under that same policy, and its tool answers',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-dsh-policy-home-' }))
            const compat = yield* makeKernel([base, dshCompatPlugin({ home, pluginsDir: dshfiles })])
            // A dry run writes the generated plugin directory the language host starts, without installing anything.
            const imported = yield* compat.invoke(dshImport, { path: `${dshfiles}/policies`, dryRun: true })
            assert.strictEqual(imported.installed, null)
            assert.strictEqual(imported.report.state, 'active')
            const root = path.join(home, 'dsh-compat', imported.report.pluginId)
            const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest))(
              yield* fs.readFileString(path.join(root, 'maocode.plugin.json')),
            )
            const languages = yield* makeLanguageHost()
            const spec: LanguagePluginSpec = { id: manifest.id, version: manifest.version, kind: 'stdio', root, entry: manifest.command, grant: noGrant }
            const served = yield* makeKernel([base, languages.plugin(spec)])
            // The host starts this child only when it can take the network away, and under that prefix.
            const rows = yield* Schema.decodeUnknownEffect(RuleRows)(yield* served.invokeEncoded('dsh-policies.policiesList', {}))
            assert.deepStrictEqual([...rows.rules], [])
          }),
        ).pipe(Effect.provide(platform)),
      // One describe child plus one confined language-host child, each booting real Cordis.
      120_000,
    )
  })
})
