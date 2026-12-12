import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `tooling/land-queue/orphan-sweep.sh` is the ONE rule for "a process a gate left behind": the gate sweeps what it selects
 * (`land-git.sh`) and the periodic check reports it (`verification/src/checks/lander.ts`). This test drives it over recorded
 * `ps` dumps, so the rule is proven without a real leak: pid 1 parent, the lander clone in the command line or the cwd,
 * and an age at or past the gate budget.
 */
const script = 'tooling/land-queue/orphan-sweep.sh'

const root = '/Users/me/wt/_lander'

/** What `ps -A -ww -o pid=,ppid=,etime=,command=` prints, cut to the rows that matter here. */
const dump = (...rows: ReadonlyArray<string>) => `${rows.join('\n')}\n`

interface Orphan {
  readonly pid: number
  readonly ageSeconds: number
  readonly command: string
}

const execute = (
  argv: ReadonlyArray<string>,
  files: Readonly<Record<string, string>> = {},
  options: { readonly path?: string; readonly shell?: string } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-orphan-sweep-' })
    const written: Record<string, string> = {}
    for (const [name, content] of Object.entries(files)) {
      written[name] = path.join(directory, name)
      yield* fs.writeFileString(written[name] ?? '', content)
    }
    const resolved = argv.map(argument => Object.entries(written).reduce((value, [name, file]) => value.replaceAll(`{${name}}`, file), argument))
    const handle = yield* spawner.spawn(
      ChildProcess.make(options.shell ?? 'bash', resolved, {
        cwd: repoRoot,
        // The gate runs its steps from a non-login shell whose PATH starts at /usr/bin: a rule that only works with a
        // package manager's awk ahead of the system one is red there, which is what this option reproduces.
        env: options.path === undefined ? {} : { PATH: options.path },
        extendEnv: true,
        stdin: 'ignore',
      }),
    )
    const [code, stdout, stderr] = yield* Effect.all(
      [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
      { concurrency: 'unbounded' },
    )
    return { code: Number(code), stdout, stderr }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const run = (args: ReadonlyArray<string>, files: Readonly<Record<string, string>> = {}) => execute([script, ...args], files)

/** The form `land-git.sh` uses: the rule is sourced, no main block runs, and the functions answer. */
const runSourced = (code: string, files: Readonly<Record<string, string>> = {}) => execute(['-c', `. ${script}\n${code}`], files)

/** The default output: one `pid<TAB>ageSeconds<TAB>command` line per selected process. */
const readOrphans = (stdout: string): ReadonlyArray<Orphan> =>
  stdout
    .split('\n')
    .filter(line => line !== '')
    .map(line => {
      const [pid, ageSeconds, ...command] = line.split('\t')
      return { pid: Number(pid), ageSeconds: Number(ageSeconds), command: command.join('\t') }
    })

describe('orphan-sweep', () => {
  it.effect('selects a pid-1 process whose command names the clone and is older than the budget', () =>
    Effect.gen(function* () {
      const dumpFile = dump(
        `  101     1 02:03:04 /usr/bin/node ${root}/apps/web/src/dev.ts --port 0`,
        `  102     1 00:10:00 /usr/bin/node /somewhere/else/app.ts`,
        `  103   101 02:03:04 /usr/bin/node ${root}/apps/web/src/dev.ts --port 0`,
        `  104     1 00:10 /usr/bin/node ${root}/apps/web/src/dev.ts --port 0`,
      )
      const result = yield* run(['--root', root, '--budget-seconds', '3600', '--ps-file', '{ps}'], { ps: dumpFile })
      assert.strictEqual(result.code, 0, result.stderr)
      assert.deepStrictEqual(readOrphans(result.stdout), [{ pid: 101, ageSeconds: 7384, command: `/usr/bin/node ${root}/apps/web/src/dev.ts --port 0` }])
    }),
  )

  it.effect('keeps a process whose cwd is under the clone when its command line is not', () =>
    Effect.gen(function* () {
      const ps = dump(
        `  201     1 01:00:00 /usr/bin/node --import vite`,
        `  202     1 01:00:00 /usr/bin/node --import vite`,
        `  203     1 01:00:00 /usr/bin/node --import vite`,
      )
      const cwd = `201\t${root}/apps/web\n202\t/Users/me/work/other\n`
      const result = yield* run(['--root', root, '--budget-seconds', '60', '--ps-file', '{ps}', '--cwd-file', '{cwd}'], { ps, cwd })
      assert.strictEqual(result.code, 0, result.stderr)
      assert.deepStrictEqual(
        readOrphans(result.stdout).map(orphan => orphan.pid),
        [201],
      )
    }),
  )

  it.effect('reads the three etime shapes macOS and Linux print, and the budget boundary is inclusive', () =>
    Effect.gen(function* () {
      const ps = dump(
        `  301     1    10:00 /usr/bin/node ${root}/a.mjs`,
        `  302     1 01:00:00 /usr/bin/node ${root}/b.mjs`,
        `  303     1 2-03:04:05 /usr/bin/node ${root}/c.mjs`,
        `  304     1       59 /usr/bin/node ${root}/d.mjs`,
      )
      const result = yield* run(['--root', root, '--budget-seconds', '3600', '--ps-file', '{ps}'], { ps })
      assert.strictEqual(result.code, 0, result.stderr)
      assert.deepStrictEqual(
        readOrphans(result.stdout).map(orphan => [orphan.pid, orphan.ageSeconds]),
        [
          [302, 3600],
          [303, 183845],
        ],
      )
    }),
  )

  it.effect('takes several roots and prints bare pids for the gate that ends what it selected', () =>
    Effect.gen(function* () {
      const ps = dump(
        `  401     1 00:05:00 /usr/bin/node ${root}/gate-wt/a.ts`,
        `  402     1 00:05:00 /usr/bin/node ${root}-clone/b.ts`,
        `  403     1 00:05:00 /usr/bin/node /Users/me/elsewhere/c.ts`,
      )
      const result = yield* run(['--root', `${root}/gate-wt`, '--root', `${root}-clone`, '--budget-seconds', '0', '--pids', '--ps-file', '{ps}'], {
        ps,
      })
      assert.strictEqual(result.code, 0, result.stderr)
      assert.deepStrictEqual(result.stdout.trim().split('\n'), ['401', '402'])
    }),
  )

  /**
   * The lander gate's own shell: `/bin/bash` (3.2 on macOS) from a non-login PATH that starts at `/usr/bin`, so the host's
   * own awk answers. This case exists because the rule passed here only with a package manager's gawk ahead of it, while
   * the gate's BSD awk reads a multi-line `-v` as a program string and prints nothing.
   */
  it.effect('under the system bash and the gate PATH, several roots still answer bare pids', () =>
    Effect.gen(function* () {
      const hasSystemBash = yield* FileSystem.FileSystem.pipe(
        Effect.flatMap(fs => fs.exists('/bin/bash')),
        Effect.provide(NodeServices.layer),
      )
      if (!hasSystemBash) return
      const ps = dump(
        `  401     1 00:05:00 /usr/bin/node ${root}/gate-wt/a.ts`,
        `  402     1 00:05:00 /usr/bin/node ${root}-clone/b.ts`,
        `  403     1 00:05:00 /usr/bin/node /Users/me/elsewhere/c.ts`,
      )
      const result = yield* execute(
        [script, '--root', `${root}/gate-wt`, '--root', `${root}-clone`, '--budget-seconds', '0', '--pids', '--ps-file', '{ps}'],
        { ps },
        { path: '/usr/bin:/bin:/usr/sbin:/sbin', shell: '/bin/bash' },
      )
      assert.strictEqual(result.code, 0, result.stderr)
      assert.deepStrictEqual(result.stdout.trim().split('\n'), ['401', '402'])
    }),
  )

  it.effect('sourced, the same rule answers the gate through orphan_ps and orphan_pids', () =>
    Effect.gen(function* () {
      const ps = dump(`  601     1 00:05:00 /usr/bin/node ${root}/gate-wt/a.ts`, `  602     1 00:00:01 /usr/bin/node ${root}/gate-wt/b.ts`)
      const result = yield* runSourced(`orphan_pids 60 ${root}/gate-wt < {ps}`, { ps })
      assert.strictEqual(result.code, 0, result.stderr)
      assert.deepStrictEqual(result.stdout.trim().split('\n'), ['601'])
    }),
  )

  it.effect('a missing root is a refusal that names the flag, never a silent empty answer', () =>
    Effect.gen(function* () {
      const result = yield* run(['--ps-file', '{ps}'], { ps: dump(`  501     1 00:05:00 /usr/bin/node ${root}/a.ts`) })
      assert.strictEqual(result.code, 2)
      assert.match(result.stderr, /--root/u)
    }),
  )
})
