import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Runtime, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import * as TestConsole from 'effect/testing/TestConsole'
import type { StepOutcome } from '../../lint-all/main.ts'
import { Handover } from '../handover.ts'

const root = '/lane'
const treeText = (...files: ReadonlyArray<string>) =>
  JSON.stringify({ rulesRun: 3, reds: files.map(file => ({ rule: 'sleep', file, message: `${file} waits a fixed time` })) })
const outcome = (name: string, code: number, stdout: string): StepOutcome => ({ name, code, millis: 10, stdout, stderr: '' })
const tree = (...files: ReadonlyArray<string>) => outcome('tree', files.length > 0 ? 1 : 0, treeText(...files))
const typeError = (file: string, line: number) => `${file}(${String(line)},7): error TS2322: Type 'string' is not assignable to type 'number'.\n`

describe('what the handover check runs', () => {
  const reach = (...changed: ReadonlyArray<string>) => Handover.reachOf({ changed, deleted: [], oxlintMoved: false })

  it('holds the typecheck, the changed files oxlint reads, the unused exports and the tree rules for a line with code', () => {
    const steps = Handover.stepsOf({ reach: reach('plugins/threads/src/index.ts', 'plans/README.md'), base: 'main', oxlintList: '/list' })
    assert.deepStrictEqual(
      steps.map(({ step }) => step),
      ['typecheck', 'lint', 'tree'],
    )
    assert.include(steps[0]?.command ?? [], 'NOTRECODE_TYPECHECK_BASE=main')
    assert.includeMembers([...(steps[1]?.command ?? [])], ['oxlint,unused', '--oxlint-files', '/list'])
    assert.deepStrictEqual(reach('plugins/threads/src/index.ts', 'plans/README.md').oxlintFiles, ['plugins/threads/src/index.ts'])
  })

  it('reads the whole of main where it is compared, and skips oxlint when main has none of the files', () => {
    const steps = Handover.stepsOf({ reach: { ...reach('plugins/threads/src/new.ts'), oxlintFiles: [] }, oxlintList: '/list' })
    assert.include(steps[0]?.command ?? [], '--all')
    assert.include(steps[1]?.command ?? [], 'unused')
    assert.notInclude(steps[1]?.command ?? [], '--oxlint-files')
  })

  it('leaves the type checker out of a line of documents', () => {
    const steps = Handover.stepsOf({ reach: reach('plans/README.md'), base: 'main', oxlintList: '/list' })
    assert.notInclude(
      steps.map(({ step }) => step),
      'typecheck',
    )
  })
})

describe('what counts against a line', () => {
  it('is only what main does not have, wherever the line moved it', () => {
    const line = outcome('typecheck', 2, typeError('plugins/a/src/old.ts', 40) + typeError('plugins/a/src/new.ts', 3))
    const main = outcome('typecheck', 2, typeError('plugins/a/src/old.ts', 12))
    const judged = Handover.judge({ step: 'typecheck', line, main, root })
    assert.deepStrictEqual(
      [judged.own, judged.mains].map(rows => rows.map(row => row.file)),
      [['<ws>/plugins/a/src/new.ts'], ['<ws>/plugins/a/src/old.ts']],
    )
    const { code, lines } = Handover.report([judged])
    assert.strictEqual(code, 1)
    assert.include(lines[0], 'red: typecheck plugins/a/src/new.ts TS2322')
    assert.include(lines[1], 'main is red too: typecheck plugins/a/src/old.ts')
    assert.include(lines.at(-1), '1 red from this line')
  })

  it('is nothing when every red is main’s: green, and they are named', () => {
    const { code, lines } = Handover.report([Handover.judge({ step: 'tree', line: tree('a.ts'), main: tree('a.ts'), root })])
    assert.strictEqual(code, 0)
    assert.include(lines[0], 'main is red too: tree a.ts')
    assert.include(lines.at(-1), 'handover: green (1 red on main already')
  })

  it('is every red when main cannot be read, and the check says so', () => {
    for (const main of [{ unknown: 'no packages' }, outcome('tree', 137, ''), undefined]) {
      const { code, lines } = Handover.report([Handover.judge({ step: 'tree', line: tree('a.ts'), main, root })])
      assert.strictEqual(code, 1)
      assert.isTrue(lines.some(line => line.includes('could not be compared with main')))
    }
  })

  it('has no verdict from a step whose output names nothing: never a pass', () => {
    for (const line of [outcome('tree', 2, ''), outcome('tree', 0, ''), outcome('tree', 0, JSON.stringify({ rulesRun: 0, reds: [] }))])
      assert.strictEqual(Handover.report([Handover.judge({ step: 'tree', line, root })]).code, 2)
    assert.strictEqual(Handover.report([Handover.judge({ step: 'typecheck', line: outcome('typecheck', 124, 'late'), root })]).code, 2)
  })

  it('is red for a step that crashed, never compared by the half it printed', () => {
    const half = typeError('plugins/a/src/old.ts', 40)
    for (const code of [134, 137, 139]) {
      const judged = Handover.judge({ step: 'typecheck', line: outcome('typecheck', code, half), main: outcome('typecheck', 2, half), root })
      const said = Handover.report([judged], 'fleet-a')
      assert.strictEqual(said.code, 1)
      assert.deepStrictEqual(said.lines, [
        `red: typecheck crashed on fleet-a (exit ${String(code)}), not checked: run it again on another host`,
        'handover: 1 step crashed, not checked: run it again on another host',
      ])
    }
  })

  it('does not compare with a main whose step crashed', () => {
    const line = outcome('typecheck', 2, typeError('a.ts', 1))
    const judged = Handover.judge({ step: 'typecheck', line, main: outcome('typecheck', 139, typeError('a.ts', 1)), root })
    assert.lengthOf(judged.own, 1)
    assert.isDefined(judged.uncompared)
  })
})

/** A real repository whose own small check reads the tree: a file that says `bad` is red. */
const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const at = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-handover-' }))
  const git = Effect.fn('git')(function* (...args: ReadonlyArray<string>) {
    const child = yield* ChildProcess.make('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: at,
      stdin: 'ignore',
    })
    const text = yield* Stream.mkString(Stream.decodeText(child.stdout))
    assert.strictEqual(Number(yield* child.exitCode), 0, `git ${args.join(' ')}`)

    return text.trim()
  })
  const commit = Effect.fn('commit')(function* (files: Readonly<Record<string, string>>) {
    for (const [file, text] of Object.entries(files)) yield* fs.writeFileString(path.join(at, file), text)
    yield* git('add', '-A')
    yield* git('commit', '-q', '-m', 'step')

    return yield* git('rev-parse', 'HEAD')
  })
  yield* git('init', '-q')
  const script = `reds=; for f in *.ts; do grep -q bad "$f" && reds="$reds\${reds:+,}{\\"rule\\":\\"bad\\",\\"file\\":\\"$f\\",\\"message\\":\\"bad\\"}"; done
echo "{\\"rulesRun\\":1,\\"reds\\":[$reds]}"; git rev-parse HEAD >>.git/asked; [ -z "$reds" ]\n`
  const base = yield* commit({ 'check.sh': script, 'main.ts': 'bad\n', 'line.ts': 'good\n' })
  const check = Handover.run({ root: at, base, concurrency: 1, steps: [{ step: 'tree', command: ['sh', 'check.sh'] }] }).pipe(
    Effect.map(({ judged }) => ({ judged, ...Handover.report(judged) })),
  )
  const asked = fs.readFileString(path.join(at, '.git/asked')).pipe(Effect.map(text => text.trim().split('\n')))

  return { at, base, commit, check, asked, head: git('rev-parse', 'HEAD') }
})

describe('the handover check on a real checkout', () => {
  it.effect('refuses for the line’s own red, names main’s, and leaves the checkout on the line', () =>
    Effect.gen(function* () {
      const { asked, base, check, commit, head } = yield* repository
      const line = yield* commit({ 'line.ts': 'bad\n' })
      const { code, judged } = yield* check
      assert.strictEqual(code, 1)
      assert.deepStrictEqual(
        judged.map(({ mains, own }) => [own.map(row => row.file), mains.map(row => row.file)]),
        [[['<ws>/line.ts'], ['<ws>/main.ts']]],
      )
      assert.deepStrictEqual(yield* asked, [line, base])
      assert.strictEqual(yield* head, line)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('passes a line that is red only where main is', () =>
    Effect.gen(function* () {
      const { check, commit } = yield* repository
      yield* commit({ 'line.ts': 'better\n' })
      assert.strictEqual((yield* check).code, 0)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('never reads main for a green line', () =>
    Effect.gen(function* () {
      const { asked, check, commit } = yield* repository
      const line = yield* commit({ 'main.ts': 'fixed\n' })
      assert.strictEqual((yield* check).code, 0)
      assert.deepStrictEqual(yield* asked, [line])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('does not compare with main when the line changes the installed packages', () =>
    Effect.gen(function* () {
      const { asked, check, commit } = yield* repository
      const line = yield* commit({ 'pnpm-lock.yaml': 'new\n' })
      const { code, lines } = yield* check
      assert.strictEqual(code, 1)
      assert.isTrue(lines.some(each => each.includes('pnpm-lock.yaml')))
      assert.deepStrictEqual(yield* asked, [line])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // The real commands on a small repository: a step that ends red but whose findings nobody reads would be no refusal.
  it.live('ends red and names the step for a red of the real lint and of the real tree rules', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const tools = path.resolve(import.meta.dirname, '../../..')
      const { at, commit } = yield* repository
      yield* fs.makeDirectory(path.join(at, 'node_modules/.bin'), { recursive: true })
      yield* fs.symlink(path.join(tools, 'node_modules/.bin/oxlint'), path.join(at, 'node_modules/.bin/oxlint'))
      const files = path.join(at, '.git/files')
      yield* fs.writeFileString(files, 'line.ts')
      const treeRules = `import { treeCheck } from '${path.join(tools, 'tooling/tree-rules/main.ts')}'
import { Effect } from 'effect'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
NodeRuntime.runMain(treeCheck({ root: process.argv[1], args: [] }).pipe(Effect.provide(NodeServices.layer)))`
      const base = yield* commit({ '.gitignore': 'node_modules\n', '.oxlintrc.json': '{"rules":{"no-debugger":"error"}}', 'line.ts': 'export const a = 1\n' })
      yield* commit({ 'line.ts': 'debugger\n', 'NOTES.md': '<<<<<<< mine\n' })

      const red = yield* Handover.check({
        root: at,
        base,
        concurrency: 2,
        steps: [
          { step: 'lint', command: ['node', path.join(tools, 'tooling/lint-all/main.ts'), '--allow-local', '--steps', 'oxlint', '--oxlint-files', files] },
          { step: 'tree', command: ['sh', '-c', 'cd "$0" && exec node --input-type=module -e "$1" "$2"', tools, treeRules, at] },
        ],
      }).pipe(Effect.flip)
      const said = (yield* TestConsole.errorLines).join('\n')
      assert.strictEqual(red._tag === 'HandoverRed' ? red[Runtime.errorExitCode] : 0, 1, said)
      assert.include(said, 'red: lint line.ts')
      assert.include(said, 'red: tree NOTES.md conflict-markers')
      // The rules that count the files they read are red here too: this repository holds three.
      assert.match(said, /^handover: \d+ red from this line/mu)
    }).pipe(Effect.scoped, Effect.provide([NodeServices.layer, TestConsole.layer])),
  )
})
