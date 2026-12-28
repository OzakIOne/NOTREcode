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
 * `fs.reveal`: a file reference's Show in Finder. A window opens on the server's screen, so only the installation's own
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
        const target = yield* Workspace.clientResolver(options.resolve)(input.path, input.thread)
        if (!(yield* fs.exists(target.absolute).pipe(Effect.mapError(toFsFailure(target.relative)))))
          return yield* new FileNotFound({
            path: target.relative,
            hint: `Nothing exists at ${target.relative}: it was moved or removed since it was mentioned.`,
          })
        yield* Reveal.run(spawner, Reveal.command({ platform, file: target.absolute, folder: path.dirname(target.absolute) })).pipe(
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
