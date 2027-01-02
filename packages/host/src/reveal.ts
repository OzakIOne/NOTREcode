import { Effect, Schema } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'

/** One file manager invocation: an absolute program and its arguments, never a shell line. */
interface RevealCommand {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

/** The platform's file manager is missing or refused; each caller words what a person does instead. */
class FileManagerFailure extends Schema.TaggedError<FileManagerFailure>()('FileManagerFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * Show in Finder (DSH's image menu and file references, owner rounds 12 and 13): the file selected in the platform's
 * file manager, or its folder where the manager cannot select one (`xdg-open` on Linux opens whatever the desktop maps
 * folders to). `fs.reveal`, `artifacts.reveal` and `leftovers.openSaved` all open it through here.
 */
export class Reveal {
  static readonly command = (options: { readonly platform: string; readonly file: string; readonly folder: string }): RevealCommand => {
    if (options.platform === 'darwin') return { command: '/usr/bin/open', args: ['-R', options.file] }
    if (options.platform === 'win32') return { command: 'C:\\Windows\\explorer.exe', args: [`/select,${options.file}`] }
    return { command: '/usr/bin/xdg-open', args: [options.folder] }
  }

  /** A window on the folder itself, with nothing selected in it. */
  static readonly folderCommand = (options: { readonly platform: string; readonly folder: string }): RevealCommand => {
    if (options.platform === 'darwin') return { command: '/usr/bin/open', args: [options.folder] }
    if (options.platform === 'win32') return { command: 'C:\\Windows\\explorer.exe', args: [options.folder] }
    return { command: '/usr/bin/xdg-open', args: [options.folder] }
  }

  /**
   * The file opened in the application the platform gives its type, as a double click in the file manager does: a page
   * opens in the default browser from disk (`file://`). Callers restrict the types, since some files run when opened.
   */
  static readonly openCommand = (options: { readonly platform: string; readonly file: string }): RevealCommand => {
    if (options.platform === 'darwin') return { command: '/usr/bin/open', args: [options.file] }
    if (options.platform === 'win32') return { command: 'C:\\Windows\\explorer.exe', args: [options.file] }
    return { command: '/usr/bin/xdg-open', args: [options.file] }
  }

  /** Runs the command and waits for its exit; a missing program or a failed exit is a `FileManagerFailure`. */
  static readonly run = Effect.fn('file manager open')(function* (spawner: ChildProcessSpawner.ChildProcessSpawner['Service'], command: RevealCommand) {
    const refused = (detail: string) =>
      new FileManagerFailure({ message: `${command.command} could not show it: ${detail}`, hint: 'Open the folder yourself on the machine that holds it.' })
    const code = yield* Effect.scoped(
      Effect.flatMap(
        spawner.spawn(ChildProcess.make(command.command, command.args, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })),
        handle => handle.exitCode,
      ),
    ).pipe(Effect.mapError(error => refused(error.message)))
    if (code !== 0) return yield* refused(`it exited with ${code}`)
  })
}
