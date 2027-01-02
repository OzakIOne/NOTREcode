import { Host } from '@notrecode/host'
import { Reveal } from '@notrecode/host/reveal'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, localParticipant, type Participant } from '@notrecode/kernel/invocation'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { FileNotFound, fsReveal, RevealRefused } from './contracts.ts'
import { toFsFailure } from './fs-errors.ts'
import { Workspace, type Resolver } from './workspace.ts'

/**
 * `fs.reveal`: a file reference's Show in Finder, or with `open` a page in the default browser (VS Code's Open in Default
 * Browser, a double click in Finder). A window opens on the server's screen, so only the installation's own
 * user may ask, and only for a path the workspace resolver accepts (inside the calling thread's project, no symbolic
 * link out of it).
 */
export const revealFile = Effect.fn('fs reveal setup')(function* (options: {
  readonly resolve: Resolver
  readonly localParticipant?: Participant | undefined
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const platform = (yield* Host).platform

  const local = options.localParticipant ?? localParticipant
  return contribute(fsReveal).impl({
    name: 'file-manager',
    strength: 'default',
    run: input =>
      Effect.gen(function* () {
        const caller = (yield* CurrentInvocation).participant
        if (caller.id !== local.id || caller.kind !== local.kind)
          return yield* new RevealRefused({
            reason: 'remote-caller',
            message: `${caller.kind} caller ${caller.id} is not this machine's own user, so no file manager opens for it`,
            hint: 'Show in Finder works from the web page or the CLI of the machine notrecode runs on.',
          })
        // Opening runs what the platform maps the type to, and some files run themselves: only a page opens.
        if (input.open === true && !/\.html?$/iu.test(input.path))
          return yield* new RevealRefused({
            reason: 'not-a-page',
            message: `${input.path} is not an HTML page, so it is not opened`,
            hint: 'Use Show in Finder to see it in its folder.',
          })
        const target = yield* Workspace.clientResolver(options.resolve)(input.path, input.thread)
        if (!(yield* fs.exists(target.absolute).pipe(Effect.mapError(toFsFailure(target.relative)))))
          return yield* new FileNotFound({
            path: target.relative,
            hint: `Nothing exists at ${target.relative}: it was moved or removed since it was mentioned.`,
          })
        const command =
          input.open === true
            ? Reveal.openCommand({ platform, file: yield* pageToOpen(fs, target.relative, target.absolute) })
            : Reveal.command({ platform, file: target.absolute, folder: path.dirname(target.absolute) })
        yield* Reveal.run(spawner, command).pipe(
          Effect.mapError(
            failure =>
              new RevealRefused({
                reason: 'no-file-manager',
                message: failure.message,
                hint: 'Open the folder yourself; the message names the program that failed.',
              }),
          ),
        )

        return { path: target.absolute }
      }).pipe(Effect.withSpan('fs reveal')),
  })
})

/** The file a page open starts: the real path behind every link, a regular file ending in .html or .htm. */
export const pageToOpen = Effect.fn('fs reveal page')(function* (fs: FileSystem.FileSystem, asked: string, absolute: string) {
  const real = yield* fs.realPath(absolute).pipe(Effect.mapError(toFsFailure(asked)))
  const info = yield* fs.stat(real).pipe(Effect.mapError(toFsFailure(asked)))
  if (info.type !== 'File' || !/\.html?$/iu.test(real))
    return yield* new RevealRefused({
      reason: 'not-a-page',
      message: `${asked} is not an HTML page, so it is not opened`,
      hint: 'Use Show in Finder to see it in its folder.',
    })

  return real
})
