import { Effect, Option, Result, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { maxBytes, Pending } from './attachments.ts'

const Row = Schema.Array(Schema.Struct({ ...Pending.fields, bytes: Schema.Uint8Array }))
export type FileRow = typeof Row.Type
const decode = Schema.decodeUnknownOption(Row)
const refused = 'Device storage is full or unavailable. You can still send these files now or free space and reattach them.'
/** The record is not on this device any more (cleared, or another browser profile): unlike a refusal, reading again finds nothing. */
class DraftFilesGone extends Schema.TaggedError<DraftFilesGone>()('DraftFilesGone', { message: Schema.String, hint: Schema.String }) {}
type Keep = (key: string) => boolean
interface Rows {
  get(key: string): Effect.Effect<unknown, string>
  put(key: string, value: FileRow): Effect.Effect<void, string>
  clean(keep: Keep): Effect.Effect<void, string>
}

const make = (rows: Rows, limit = maxBytes) => ({
  save: (key: string, files: ReadonlyArray<Pending>) =>
    Effect.gen(function* () {
      const row = []
      let total = 0
      for (const file of files) {
        const { upload: _upload, dataUrl, ...metadata } = file
        const split = dataUrl.indexOf(',') + 1
        total += file.size
        if (total > limit) return yield* Effect.fail('These files exceed the device draft limit. You can still send them now or remove some files.')
        const decoded = Base64.decode(dataUrl.slice(split))
        if (!split || Result.isFailure(decoded) || decoded.success.length !== file.size) return yield* Effect.fail(refused)
        row.push({ ...metadata, dataUrl: dataUrl.slice(0, split), bytes: decoded.success })
      }
      yield* rows.put(key, row)
    }),
  read: (key: string, current = () => true) =>
    Effect.gen(function* () {
      const row = decode(yield* rows.get(key))
      if (!current()) return []
      if (Option.isNone(row))
        return yield* Effect.fail(new DraftFilesGone({ message: 'Could not restore the draft files on this device.', hint: 'Reattach them before sending.' }))

      return row.value.map(({ bytes, ...file }) => ({ ...file, dataUrl: file.dataUrl + Base64.encode(bytes) }))
    }),
  clean: rows.clean,
})

const memory = (rows: Map<string, FileRow>, limit = maxBytes, full = false) =>
  make(
    {
      get: key => Effect.sync(() => rows.get(key)),
      put: (key, value) =>
        full
          ? Effect.fail(refused)
          : Effect.sync(() => {
              rows.set(key, structuredClone(value))
            }),
      clean: keep =>
        Effect.sync(() => {
          for (const key of rows.keys()) if (!keep(key)) rows.delete(key)
        }),
    },
    limit,
  )

/** Open only for overflow files. A transaction owns its connection until commit, including on tab close. */
const transaction = (mode: IDBTransactionMode, run: (store: IDBObjectStore) => void) =>
  Effect.callback<void, string>(resume => {
    const fail = () => resume(Effect.fail(refused))
    try {
      const open = globalThis.indexedDB.open('notrecode-draft-files', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('files')
      open.onerror = fail
      open.onsuccess = () => {
        const db = open.result
        try {
          const tx = db.transaction('files', mode)
          tx.oncomplete = () => resume(Effect.void)
          tx.onabort = fail
          run(tx.objectStore('files'))
        } catch {
          fail()
        } finally {
          db.close()
        }
      }
    } catch {
      fail()
    }
  })

const browser = make({
  get: key =>
    Effect.gen(function* () {
      let value: unknown
      yield* transaction('readonly', store => {
        const request = store.get(key)
        request.onsuccess = () => {
          value = request.result
        }
      })

      return value
    }),
  put: (key, row) => transaction('readwrite', store => store.put(row, key)),
  clean: keep =>
    transaction('readwrite', store => {
      const request = store.openKeyCursor()
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) return
        if (typeof cursor.key === 'string' && !keep(cursor.key)) store.delete(cursor.key)
        cursor.continue()
      }
    }),
})

export const DeviceFiles = { browser, memory }
