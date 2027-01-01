import { Clock, Effect, FileSystem, Path, Schema } from 'effect'
import { EditRecord, type EditVersion, type LockEntry, PluginOperationFailed } from './contracts.ts'

/**
 * The record of what this installation changed in one installed plugin (`<home>/plugins/<id>/edits.json`,
 * plans/work/plugin-source.md step 2): every version that went live, the person's words that asked for it and the version
 * before it. `plugins.edit.undo` reads it to know what it may put back, and an update reads it to say what the person
 * wanted, which a difference between files does not. Never pruned while the plugin is installed; removal keeps it under
 * `<home>/plugin-edits`.
 */

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(EditRecord))

const failed = (message: string, hint: string) => new PluginOperationFailed({ message, hint })

/**
 * What the file holds; `undefined` when the plugin was never edited, which is not an error. A damaged record is refused,
 * because an undo that guessed would write a version nobody asked for.
 */
export const readEdits = Effect.fn('plugin edits read')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  if (!(yield* fs.exists(file))) return undefined

  return yield* decodeRecord(yield* fs.readFileString(file)).pipe(
    Effect.mapError(error =>
      failed(
        `${file} is not a record of plugin changes: ${error.message}`,
        `Delete ${file} to forget the changes it holds, or reinstall the plugin (\`notre plugins update <id>\`) once you took them elsewhere.`,
      ),
    ),
  )
})

/** One more version at the end of the record, written with the moment it went live. */
export const appendEdit = Effect.fn('plugin edits append')(function* (options: {
  readonly file: string
  readonly id: string
  readonly original: LockEntry
  readonly version: Omit<EditVersion, 'at'>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const known = yield* readEdits(options.file)
  const at = yield* Clock.currentTimeMillis
  const record: EditRecord = { id: options.id, original: options.original, versions: [...(known?.versions ?? []), { ...options.version, at }] }
  yield* fs.makeDirectory(path.dirname(options.file), { recursive: true })
  yield* fs.writeFileString(options.file, `${JSON.stringify(record, null, 2)}\n`)

  return record
})
