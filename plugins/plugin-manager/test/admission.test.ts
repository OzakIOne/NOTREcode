import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { PluginManifest } from '@notrecode/runtime'
import { Effect, FileSystem, Path } from 'effect'
import { admitSource, type AdmissionLimits, type AdmissionReport } from '../src/admission.ts'
import { Sources } from '../src/sources.ts'

/**
 * A plugin must arrive with the source a person edits (plans/work/plugin-source.md, "One source rule at every
 * boundary", items 1–3). Every case below is a real folder on disk: the check reads files, and nothing here is
 * imported or run.
 */

/** A plugin folder on disk: `plugin/` inside a temporary folder of its own, so a path beside it can be tried. */
const folder = (files: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const base = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-admission-' })
    const root = path.join(base, 'plugin')
    for (const [name, text] of Object.entries(files)) {
      const target = path.join(root, name)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.writeFileString(target, text)
    }

    return { base, root }
  })

const manifest: PluginManifest = { id: 'greeter', entry: 'src/main.ts' }

const admit = (options: { readonly root: string; readonly manifest?: PluginManifest; readonly limits?: Partial<AdmissionLimits> | undefined }) =>
  admitSource({ root: options.root, manifest: options.manifest ?? manifest, limits: options.limits })

/** Runs one case against the folder it writes; the temporary folder goes away when the case ends. */
const inspecting = <A, E>(
  files: Record<string, string>,
  use: (tree: { readonly base: string; readonly root: string }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const tree = yield* folder(files)
    return yield* use(tree)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('plugin source admission', () => {
  it.effect('admits an ordinary TypeScript plugin with the imports and views it needs', () =>
    inspecting(
      {
        'notrecode.plugin.json': JSON.stringify({ id: 'greeter', entry: 'src/main.ts' }),
        'src/main.ts': "import { view } from './view.ts'\nimport { note } from './note/index.ts'\nimport './panel.css'\nexport default view(note)\n",
        'src/view.ts': 'export const view = (note: string) => note\n',
        'src/note/index.ts': "export const note = 'hi'\n",
        'src/panel.css': '.panel { color: rebeccapurple }\n',
        'README.md': '# Greeter\n',
      },
      ({ root }) =>
        Effect.gen(function* () {
          const report: AdmissionReport = yield* admit({ root, manifest: yield* Sources.readManifest(root) })
          assert.isTrue(report.admitted)
          assert.deepStrictEqual(report.refusals, [])
          assert.deepStrictEqual(report.flagged, [])
          assert.deepStrictEqual(report.unresolved, [])
          assert.strictEqual(report.files, 6)
          assert.isAbove(report.bytes, 0)
          assert.include(report.message, 'Source present')
          assert.include(report.hint, 'src/main.ts')
        }),
    ),
  )

  it.effect('refuses a symbolic link, and names it', () =>
    inspecting({ 'src/main.ts': 'export default 1\n' }, ({ root }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.symlink(path.join(root, 'src/main.ts'), path.join(root, 'src/link.ts'))
        const report = yield* admit({ root })
        assert.isFalse(report.admitted)
        assert.strictEqual(report.refusals[0]?.path, 'src/link.ts')
        assert.include(report.refusals[0]?.reason ?? '', 'symbolic link')
        assert.include(report.message, 'src/link.ts')
      }),
    ),
  )

  it.effect('refuses an entry that leaves the plugin folder', () =>
    inspecting({ 'main.ts': 'export default 1\n' }, ({ base, root }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.writeFileString(path.join(base, 'outside.ts'), 'export default 2\n')
        const report = yield* admit({ root, manifest: { id: 'greeter', entry: '../outside.ts' } })
        assert.isFalse(report.admitted)
        assert.strictEqual(report.refusals[0]?.path, '../outside.ts')
        assert.include(report.refusals[0]?.reason ?? '', 'leaves the plugin folder')
      }),
    ),
  )

  it.effect('refuses two paths that fold to one name on another machine', () =>
    inspecting({ 'README.md': '# Greeter\n', 'readme.md': '# Greeter, again\n', 'src/main.ts': 'export default 1\n' }, ({ root }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const stored = (yield* fs.readDirectory(root)).filter(name => name.toLowerCase() === 'readme.md')
        const report = yield* admit({ root })
        // A machine that folds case keeps one file for both names, and then there is no pair to refuse.
        assert.strictEqual(report.admitted, stored.length === 1)
        if (stored.length === 2) assert.include(report.refusals[0]?.reason ?? '', 'once case and Unicode are folded')
      }),
    ),
  )

  it.effect('refuses a tree over the limits it is given', () =>
    inspecting({ 'a.ts': '1\n', 'b.ts': '2\n', 'c.ts': '3\n', 'src/main.ts': 'export default 1\n' }, ({ root }) =>
      Effect.gen(function* () {
        const report = yield* admit({ root, limits: { files: 3 } })
        assert.isFalse(report.admitted)
        assert.include(report.refusals.map(refusal => refusal.reason).join(' '), '3-file limit')
      }),
    ),
  )

  it.effect('refuses a tree deeper than the depth it is given', () =>
    inspecting({ 'src/main.ts': 'export default 1\n', 'src/ui/panel/notes/deep.ts': 'export const deep = 1\n' }, ({ root }) =>
      Effect.gen(function* () {
        const report = yield* admit({ root, limits: { depth: 2 } })
        assert.isFalse(report.admitted)
        assert.include(report.refusals.map(refusal => refusal.reason).join(' '), 'more than 2 folders deep')
      }),
    ),
  )

  it.effect('refuses output-only dist, and names the source it needs instead', () =>
    inspecting({ 'notrecode.plugin.json': JSON.stringify({ id: 'greeter', entry: 'dist/main.js' }), 'dist/main.js': 'export default 1\n' }, ({ root }) =>
      Effect.gen(function* () {
        const report = yield* admit({ root, manifest: yield* Sources.readManifest(root) })
        assert.isFalse(report.admitted)
        assert.strictEqual(report.message, 'Only dist/main.js was supplied.')
        assert.include(report.hint, 'Include the editable entry such as src/main.ts, its imports and view sources')
        assert.deepStrictEqual(report.unresolved, ['src/main.ts'])
      }),
    ),
  )

  it.effect('lists the relative imports the plugin does not carry', () =>
    inspecting(
      {
        'src/main.ts':
          "import { panel } from './panel.ts'\nimport { note } from './note'\nimport { away } from './missing.ts'\nexport default panel(note, away)\n",
        'src/panel.ts': 'export const panel = (note: string, away: string) => note + away\n',
        'src/note.ts': "export const note = 'hi'\n",
      },
      ({ root }) =>
        Effect.gen(function* () {
          const report = yield* admit({ root })
          assert.isFalse(report.admitted)
          assert.deepStrictEqual(report.unresolved, ['src/missing.ts'])
          assert.strictEqual(report.refusals[0]?.path, 'src/missing.ts')
          assert.include(report.refusals[0]?.reason ?? '', 'is imported by src/main.ts')
        }),
    ),
  )

  it.effect('refuses a stdio command that names a file the plugin does not carry', () =>
    inspecting({ 'plugin.py': 'print("hi")\n', 'README.md': '# Greeter\n' }, ({ root }) =>
      Effect.gen(function* () {
        const report = yield* admit({ root, manifest: { id: 'greeter', kind: 'stdio', entry: 'plugin.py', command: ['python3', 'tools/run.py'] } })
        assert.isFalse(report.admitted)
        assert.strictEqual(report.refusals[0]?.path, 'tools/run.py')
        assert.include(report.refusals[0]?.reason ?? '', 'runs as the command')
      }),
    ),
  )

  it.effect('flags a minified file and still admits the plugin that carries its source', () =>
    inspecting({ 'src/main.ts': "import './bundle.js'\nexport default 1\n", 'src/bundle.js': `${'const a = 1;'.repeat(120)}\nexport { a }\n` }, ({ root }) =>
      Effect.gen(function* () {
        const report = yield* admit({ root })
        assert.isTrue(report.admitted, report.message)
        assert.deepStrictEqual(
          report.flagged.map(note => note.path),
          ['src/bundle.js'],
        )
        assert.include(report.flagged[0]?.reason ?? '', '1 000 characters')
        assert.include(report.message, 'Source present')
      }),
    ),
  )

  it.effect('works from a package.json manifest like from a notrecode.plugin.json one', () =>
    Effect.gen(function* () {
      const manifestOf = ({ root }: { readonly root: string }) =>
        Effect.gen(function* () {
          const read = yield* Sources.readManifest(root)
          return yield* admit({ root, manifest: read })
        })
      const own = yield* inspecting(
        { 'notrecode.plugin.json': JSON.stringify({ id: 'greeter', entry: 'src/main.ts' }), 'src/main.ts': 'export default 1\n' },
        manifestOf,
      )
      const pkg = yield* inspecting(
        {
          'package.json': JSON.stringify({ name: 'greeter', version: '1.0.0', notrecode: { id: 'greeter', entry: 'src/main.ts' } }),
          'src/main.ts': 'export default 1\n',
        },
        manifestOf,
      )
      assert.isTrue(own.admitted, own.message)
      assert.isTrue(pkg.admitted, pkg.message)
      assert.strictEqual(pkg.files, own.files)
    }),
  )
})
