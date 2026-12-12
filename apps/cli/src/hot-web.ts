import { Host } from '@maocode/host'
import type { KernelShape } from '@maocode/kernel'
import { Config, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `mao serve --hot`, the web half (plans/work/true-hmr.md S3): the web UI rebuilt on every save and swapped into the
 * open pages without a reload.
 *
 * A child runs the production web build in watch mode (`apps/web/src/build.ts --watch`) into the directory the server
 * serves (`NOTRECODE_WEB_DIST`, else `apps/web/dist`, as the web-app reads it). Each completed build refreshes the kernel's
 * generation: the web-app re-reads its assets per generation, and a page that sees a generation after its first checks
 * the served build (`apps/web/src/web/build-skew.ts`) and swaps the views that changed, or offers Reload when the shell
 * did. Only a checkout has the build script; a bundle reports that and serves what it embedded. Runs, and owns the
 * child, until it is interrupted.
 */
export const watchHotWeb = (options: { readonly kernel: KernelShape; readonly report: (line: string) => Effect.Effect<void> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const host = yield* Host
    const script = yield* path.fromFileUrl(new URL('../../web/src/build.ts', import.meta.url))
    if (!(yield* fs.exists(script))) return yield* options.report('hot: this build has no web UI sources; web edits need a new build and mao serve --restart')
    const override = yield* Config.option(Config.String('NOTRECODE_WEB_DIST'))
    const outDir = Option.isSome(override) ? override.value : yield* path.fromFileUrl(new URL('../../web/dist', import.meta.url))
    const child = yield* spawner.spawn(
      ChildProcess.make(host.execPath, [script, '--watch', '--out-dir', outDir], {
        cwd: path.dirname(path.dirname(script)),
        extendEnv: true,
        // A pipe this server never writes or ends: the watcher exits when it closes, which is when this process is gone.
        stdin: { stream: Stream.never },
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
    // The child is waited for, not only signalled: a watcher still flushing its compile cache after its server exited is
    // a process that outlived its owner (golden rule 13), and its last writes land in a home being removed.
    yield* Effect.addFinalizer(() =>
      child.kill({ forceKillAfter: '5 seconds' }).pipe(Effect.andThen(child.exitCode), Effect.timeout('10 seconds'), Effect.ignore),
    )
    yield* child.stderr.pipe(Stream.runDrain, Effect.forkScoped)
    yield* options.report(`hot: rebuilding the web UI into ${outDir} on every save`)
    /** The failure `mao health list` shows now, answered by the next build that completes. */
    let failing: string | undefined
    // By id: the health plugin may be off, and the CLI imports no plugin's runtime (a missing one is only not recorded).
    const health = (input: { readonly source: string; readonly problem: string; readonly hint: string; readonly status?: 'recovered' }) =>
      options.kernel.invokeEncoded('health.report', input).pipe(Effect.ignore)
    yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line => {
        if (line.startsWith('web build failed:')) {
          const problem = `${line}; the open pages keep the build they have`
          // oxlint-disable-next-line antislop/no-passthrough-variable -- snapshot: `failing` is replaced on the next line
          const previous = failing
          failing = problem
          return Effect.all([
            options.report(`hot: ${problem}`),
            previous === undefined || previous === problem
              ? Effect.void
              : health({ source: 'hot:web build', problem: previous, hint: 'A later save failed differently.', status: 'recovered' }),
            health({
              source: 'hot:web build',
              problem,
              hint: 'Fix the file the line names and save it: the next build that completes is swapped into the open pages.',
            }),
          ])
        }
        if (!line.startsWith('web build ready')) return Effect.void
        // oxlint-disable-next-line antislop/no-passthrough-variable -- snapshot: `failing` is cleared on the next line
        const answered = failing
        failing = undefined
        const recovered =
          answered === undefined ? Effect.void : health({ source: 'hot:web build', problem: answered, hint: 'A later save built.', status: 'recovered' })
        return Effect.andThen(recovered, options.kernel.refresh()).pipe(
          Effect.flatMap(() => options.report(`hot: ${line} ms, the open pages swap the views that changed`)),
          Effect.catch(error => options.report(`hot: the new web build was not served: ${error.message}`)),
        )
      }),
      Effect.withSpan('web build watch'),
    )
  }).pipe(
    Effect.catch(error => options.report(`hot: the web UI is not rebuilt on save (${error.message}); restart mao serve --hot`)),
    Effect.scoped,
  )
