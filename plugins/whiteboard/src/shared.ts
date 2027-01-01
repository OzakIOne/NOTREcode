import { drawingOrder } from './order.ts'
import { artifactsGet, artifactsPut } from '@notrecode/artifacts/contracts'
import { isLoaded, Kernel } from '@notrecode/kernel/kernel-service'
import { type SharedPanelEntry, sharedPanelsSet, sharedPanelsWatch } from '@notrecode/runtime-contracts/shared-panel-feed'
import { sharedPanelsSeed, sharePanel } from '@notrecode/runtime-contracts/shared-panels'
import { isThreadNotFound } from '@notrecode/runtime-contracts/thread-purge'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { generateNKeysBetween } from '@excalidraw/fractional-indexing'
import { Clock, Data, Effect, Equal, Option, Random, Result, Schema, Stream } from 'effect'
import {
  BoardDeleted,
  BoardInputInvalid,
  boardPanelKind,
  BoardStorageFailure,
  type BoardSummary,
  type boardNotFound,
  type Scene,
  shapeRefused,
  StaleBoardRevision,
  type whiteboardDraw,
  DrawResult,
  drawRetentionMs,
  type whiteboardUpdate,
} from './contracts.ts'
import { SceneModel } from './scene.ts'
import type { StoredBoard } from './store.ts'

/**
 * A board drawn together: its shapes, pictures and two settings are the values of one shared panel, a key each
 * (plans/work/pages-that-remember.md, "Slice 2 in detail"). A board made before keeps its drawing in its row until it is
 * opened in the panel; then it is copied once, whole, and checked against the original.
 */

const drawPrefix = 'draw:'
const DrawReceipt = Schema.Struct({ ...DrawResult.fields, client: Schema.String })
const isReceipt = Schema.is(DrawReceipt)
const shapePrefix = 'shape:'
const filePrefix = 'file:'
const backgroundKey = 'view:background'
const gridKey = 'view:grid'

/** The `sharedPanels` getter this plugin uses, by id: its contract belongs to the `shared-panels` plugin. */
const panelsGet = 'sharedPanels.get'

/** One shape, whole, with the id of its key inside and its place in the drawing order. */
const ShapeValue = (id: string) =>
  Schema.Record(Schema.String, Schema.Json).check(
    Schema.makeFilter(shape => shape['id'] === id || `a shape stored under "${shapePrefix}${id}" has that id`),
    Schema.makeFilter(shape => typeof shape['index'] === 'string' || 'a shape has its place in the drawing order, `index`'),
  )

/** A picture's place in the file store, never its bytes. */
const FileValue = Schema.Struct({ artifact: Schema.NonEmptyString, mimeType: Schema.NonEmptyString })
type FileValue = typeof FileValue.Type

const valueOf = (key: string): Schema.Decoder<unknown> | undefined => {
  if (key.startsWith(drawPrefix)) return DrawReceipt
  if (key.startsWith(shapePrefix)) return ShapeValue(key.slice(shapePrefix.length))
  if (key.startsWith(filePrefix)) return FileValue
  if (key === backgroundKey) return Schema.String.check(Schema.isMaxLength(64))
  if (key === gridKey) return Schema.NullOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)))
  return undefined
}

/** Whose panel a board's is: its thread's when it has one, else its project's, else the installation's. */
const ownerOfBoard = (board: Pick<BoardSummary, 'thread' | 'project'>) =>
  board.thread !== null ? { thread: board.thread } : board.project !== null ? { project: board.project } : {}

const isOwner = (board: Pick<BoardSummary, 'thread' | 'project'>, named: { readonly thread?: string | undefined; readonly project?: string | undefined }) => {
  const owner: { readonly thread?: string; readonly project?: string } = ownerOfBoard(board)
  return owner.thread === named.thread && owner.project === named.project
}

const storageFailure = (message: string, hint: string) => new BoardStorageFailure({ message, hint })
const needsPanels = () =>
  storageFailure(
    'this whiteboard is drawn together, and the plugin that keeps its drawing is off',
    'turn it on with `notre plugins enable shared-panels`; the drawing is unchanged',
  )

const decodeValues = Schema.decodeUnknownEffect(
  Schema.Struct({ panels: Schema.Array(Schema.Struct({ panel: Schema.String, values: Schema.Record(Schema.String, Schema.Json) })) }),
)

/** The values of a board's panel; `{}` while nothing is stored. */
const valuesOfBoard = Effect.fn('whiteboard shared values')(function* (board: BoardSummary) {
  const kernel = yield* Kernel
  if (!(yield* isLoaded(kernel, panelsGet))) return yield* needsPanels()
  const answer = yield* kernel.invokeEncoded(panelsGet, { ...ownerOfBoard(board), kind: boardPanelKind, panel: board.id }).pipe(
    Effect.flatMap(decodeValues),
    Effect.mapError(error => storageFailure(`the drawing of this whiteboard could not be read (${error._tag})`, 'try again; the drawing is unchanged')),
  )

  return answer.panels.find(each => each.panel === board.id)?.values ?? {}
})

const isElement = Schema.is(Schema.Record(Schema.String, Schema.Json))
const isFile = Schema.is(FileValue)

/** The scene the panel's values make: shapes by their place in the drawing order, then by id. */
const sceneOfValues = Effect.fn('whiteboard scene of values')(function* (values: Record<string, Schema.Json>) {
  const elements: Array<Record<string, Schema.Json>> = []
  const files: Record<string, Record<string, Schema.Json>> = {}
  const pictures: Array<readonly [string, FileValue]> = []
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith(shapePrefix) && isElement(value)) elements.push(value)
    else if (key.startsWith(filePrefix) && isFile(value)) pictures.push([key.slice(filePrefix.length), value])
  }
  const kernel = yield* Kernel
  if (pictures.length > 0 && (yield* isLoaded(kernel, artifactsGet.id))) {
    for (const [id, picture] of pictures) {
      const stored = yield* Effect.option(kernel.invoke(artifactsGet, { id: picture.artifact, include: 'base64' }))
      // A picture that is not in the store any more shows as Excalidraw's placeholder, as one still on its way does.
      if (stored._tag === 'Some' && stored.value.base64 !== null)
        files[id] = { id, mimeType: picture.mimeType, dataURL: `data:${picture.mimeType};base64,${stored.value.base64}` }
    }
  }
  const background = values[backgroundKey]
  const grid = values[gridKey]
  const scene: Scene = {
    elements: drawingOrder(elements).elements,
    appState: {
      ...(typeof background === 'string' ? { viewBackgroundColor: background } : {}),
      ...(grid === null || typeof grid === 'number' ? { gridSize: grid } : {}),
    },
    files,
  }

  return scene
})

/** Every entry of a board's panel with the revision that set it: the first answer of its feed. */
const entriesOfBoard = Effect.fn('whiteboard shared entries')(function* (board: BoardSummary) {
  const kernel = yield* Kernel
  if (!(yield* isLoaded(kernel, sharedPanelsWatch.id))) return yield* needsPanels()
  const first = yield* kernel.stream(sharedPanelsWatch, { ...ownerOfBoard(board), kind: boardPanelKind, id: board.id }).pipe(
    Stream.runHead,
    Effect.mapError(error => storageFailure(`the drawing of this whiteboard could not be read (${error._tag})`, 'try again; the drawing is unchanged')),
  )
  const entries: ReadonlyArray<SharedPanelEntry> = Option.match(first, { onNone: () => [], onSome: element => element.entries })

  return entries
})

/** The board's revision is its panel's: the newest change of any key, 0 for none. */
const revisionOf = (entries: ReadonlyArray<SharedPanelEntry>) => entries.reduce((newest, entry) => Math.max(newest, entry.revision), 0)

const valuesOfEntries = (entries: ReadonlyArray<SharedPanelEntry>) =>
  Object.fromEntries(entries.flatMap(entry => (entry.value === undefined ? [] : [[entry.key, entry.value] as const])))

/** A board's drawing from its panel and the panel's revision, for `whiteboard.read` and `whiteboard.export`. */
const sharedScene = Effect.fn('whiteboard shared scene')(function* (board: BoardSummary) {
  const entries = yield* entriesOfBoard(board)

  return { scene: yield* sceneOfValues(valuesOfEntries(entries)), revision: revisionOf(entries) }
})

/**
 * Each shape keeps its place in the drawing order. Where one has none, or the order they have is not the order of
 * the elements, every shape gets a new place in the order of the elements, which is the order Excalidraw draws.
 */
const withPlaces = (elements: ReadonlyArray<Record<string, Schema.Json>>): ReadonlyArray<Record<string, Schema.Json>> => {
  const places = elements.map(element => element['index'])
  const ordered = places.every((place, at) => typeof place === 'string' && (at === 0 || String(places[at - 1]) < place))
  if (ordered) return elements
  const fresh = generateNKeysBetween(null, null, elements.length)
  return elements.map((element, at) => ({ ...element, index: fresh[at] ?? null }))
}

const dataUrl = /^data:([\w.+-]+\/[\w.+-]+);base64,(.+)$/su

/** The values a board's drawing becomes: pictures go into the file store first, held for as long as the board is there. */
const valuesOfScene = Effect.fn('whiteboard values of scene')(function* (board: BoardSummary, scene: Scene) {
  const values: Array<{ readonly key: string; readonly value: Schema.Json }> = []
  for (const element of withPlaces(scene.elements)) values.push({ key: `${shapePrefix}${String(element['id'])}`, value: element })

  const kernel = yield* Kernel
  const pictures = Object.entries(scene.files)
  if (pictures.length > 0 && !(yield* isLoaded(kernel, artifactsPut.id))) {
    return yield* storageFailure(
      'this whiteboard has pictures, and the plugin that keeps files is off, so it can only be looked at',
      'turn it on with `notre plugins enable artifacts`, then open the board again',
    )
  }
  const kept = yield* Effect.forEach(
    pictures,
    ([id, file]) => {
      const found = dataUrl.exec(String(file['dataURL'] ?? ''))
      if (found === null) return Effect.succeed([])
      const mimeType = String(file['mimeType'] ?? found[1])
      return kernel
        .invoke(artifactsPut, {
          base64: found[2] ?? '',
          mediaType: mimeType,
          name: `whiteboard-${id}`,
          holder: `whiteboard:${board.id}`,
          ...(board.thread === null ? {} : { thread: board.thread }),
        })
        .pipe(
          Effect.mapError(error =>
            storageFailure(
              `a picture of this whiteboard could not be kept (${error.message})`,
              ('hint' in error ? error.hint : undefined) ?? 'open the board again to retry',
            ),
          ),
          Effect.map(stored => [{ key: `${filePrefix}${id}`, value: { artifact: stored.id, mimeType } }]),
        )
    },
    { concurrency: 4 },
  )
  values.push(...kept.flat())
  if (scene.appState.viewBackgroundColor !== undefined) values.push({ key: backgroundKey, value: scene.appState.viewBackgroundColor })
  if (scene.appState.gridSize !== undefined) values.push({ key: gridKey, value: scene.appState.gridSize })

  return values
})

type BoardNotFound = ReturnType<typeof boardNotFound>

/** What the boards store gives the copy. */
interface Boards {
  readonly original: (boardId: string) => Effect.Effect<StoredBoard & { readonly scene: Scene | undefined }, BoardStorageFailure | BoardNotFound>
  readonly markCopied: (boardId: string) => Effect.Effect<BoardSummary, BoardStorageFailure | BoardNotFound>
  readonly leaveThread: (boardId: string) => Effect.Effect<BoardSummary, BoardStorageFailure | BoardNotFound>
}

const lookOnly = (reason: string) => ({ shared: false, notice: `This board opens to look at only: ${reason}` })

/** The `threads.get` operation, by id: its contract lives above this plugin, as in `purge`. */
const threadsGet = 'threads.get'

/** Whether a board's thread is gone for good. Not known when `threads` is off or the thread cannot be read: then it is not gone. */
const threadGone = Effect.fn('whiteboard thread gone')(function* (thread: string) {
  const kernel = yield* Kernel
  if (!(yield* isLoaded(kernel, threadsGet))) return false
  const answer = yield* Effect.result(kernel.invokeEncoded(threadsGet, { thread }))

  return Result.isFailure(answer) && isThreadNotFound(answer.failure)
})

/**
 * `whiteboard.open`: the first time, the drawing is copied into the panel with one call and compared with the original
 * (ids, number and content). Two at once copy it once: the panel that holds values already is left alone. A board whose
 * thread is gone moves to the installation first, as a purge would have moved it, and is copied there.
 */
const openBoard = (boards: Boards) =>
  Effect.fn('whiteboard open')(function* (input: { readonly boardId: string }) {
    const stored = yield* boards.original(input.boardId)
    if (stored.summary.deletedAt !== null)
      return yield* new BoardDeleted({ message: 'this whiteboard is in Recently deleted', hint: 'restore it with whiteboard.restore before drawing on it' })
    const found =
      stored.copied || stored.summary.thread === null || !(yield* threadGone(stored.summary.thread))
        ? stored
        : { ...stored, summary: yield* boards.leaveThread(input.boardId) }
    const owner = ownerOfBoard(found.summary)
    if (found.copied || found.scene === undefined) return { board: found.summary, ...owner, shared: true, notice: null }

    const kernel = yield* Kernel
    if (!(yield* isLoaded(kernel, sharedPanelsSeed.id)))
      return { board: found.summary, ...owner, ...lookOnly('drawing together needs the shared-panels plugin (`notre plugins enable shared-panels`).') }

    const copy = Effect.gen(function* () {
      const values = yield* valuesOfScene(found.summary, found.scene ?? { elements: [], appState: {}, files: {} })
      yield* kernel.invoke(sharedPanelsSeed, { ...owner, kind: boardPanelKind, id: found.summary.id, values })
      const kept = yield* valuesOfBoard(found.summary)
      const same = Object.keys(kept).length === values.length && values.every(({ key, value }) => key in kept && Equal.equals(kept[key], value))

      return same
    })
    const copied = yield* Effect.result(copy)
    if (copied._tag === 'Failure') {
      const error = copied.failure
      const told = 'hint' in error ? error.hint : undefined
      const hint = told === undefined ? 'Try again.' : `${told.charAt(0).toUpperCase()}${told.slice(1)}.`
      return { board: found.summary, ...owner, ...lookOnly(`its drawing could not be copied to be drawn together (${error.message}). ${hint}`) }
    }
    if (!copied.success)
      return { board: found.summary, ...owner, ...lookOnly('the copy made to draw it together does not match the original, which stays as it was. Try again.') }

    return { board: yield* boards.markCopied(found.summary.id), ...owner, shared: true, notice: null }
  })

/**
 * The kind of panel boards are drawn together in. Its panel is closed while the board is in Recently deleted or not
 * copied yet, so nobody writes into half a copy; it stands for nothing under another owner than the board's own.
 */
const boardPanel = (stored: (boardId: string) => Effect.Effect<StoredBoard | undefined, BoardStorageFailure>) =>
  sharePanel({
    kind: boardPanelKind,
    plugin: 'whiteboard',
    writers: 'anyone',
    startsFrom: shapePrefix,
    whenThreadGoes: 'installation',
    value: valueOf,
    limits: { keys: 20_000, valueBytes: 1_000_000, totalBytes: 8_000_000 },
    resolve: ({ thread, project, id }) =>
      Effect.map(Schema.is(Schema.String.check(Schema.isUUID()))(id) ? stored(id) : Effect.undefined, board => {
        if (board === undefined || !isOwner(board.summary, { thread, project })) return undefined
        if (board.summary.deletedAt !== null) return { panel: id, closed: 'This board is in Recently deleted; restore it to draw on it.' }
        if (!board.copied) return { panel: id, closed: 'This board is being made ready to draw on together; open it again in a moment.' }
        return { panel: id }
      }),
  })

type Element = Record<string, Schema.Json>
type StoredShape = { readonly element: Element; readonly revision: number }
type DrawInput = typeof whiteboardDraw.input.Type
type UpdateInput = typeof whiteboardUpdate.input.Type

/** Changes one `sharedPanels.set` takes. */
const changeLimit = 500
/** Times `draw` reads the board and tries again when a shape it ties an arrow to changed meanwhile. */
const drawAttempts = 3

/** The shapes of the panel by id, each with the revision that set it. */
const shapesOf = (entries: ReadonlyArray<SharedPanelEntry>) => {
  const shapes = new Map<string, StoredShape>()
  for (const entry of entries) {
    if (entry.key.startsWith(shapePrefix) && isElement(entry.value))
      shapes.set(entry.key.slice(shapePrefix.length), { element: entry.value, revision: entry.revision })
  }

  return shapes
}

const inOrder = (shapes: ReadonlyMap<string, StoredShape>) => drawingOrder([...shapes.values()].map(shape => shape.element))

/** A shape by its id and, when it has one, its text or its label's, so a person knows which it is. */
const nameOf = (id: string, elements: ReadonlyArray<Element>) => {
  const own = elements.find(element => element['id'] === id)
  const text = own?.['type'] === 'text' ? own['text'] : elements.find(element => element['containerId'] === id && element['type'] === 'text')?.['text']
  return typeof text === 'string' && text !== '' ? `${id} ("${text}")` : id
}

/** `count` places in the drawing order after every shape there is, as Excalidraw gives them. */
const placesAfter = (elements: ReadonlyArray<Element>, count: number) =>
  Effect.try({
    try: () =>
      count === 0
        ? []
        : generateNKeysBetween(
            elements.reduce<string | null>((last, element) => {
              const place = element['index']
              return typeof place === 'string' && (last === null || place > last) ? place : last
            }, null),
            null,
            count,
          ),
    catch: cause =>
      storageFailure(
        `a shape of this whiteboard has a place in the drawing order that cannot be read, so nothing was changed (${cause instanceof Error ? cause.message : String(cause)})`,
        'open the board in the Whiteboards panel and move its shapes once; then retry',
      ),
  })

/** Excalidraw draws a shape anew only when its version moves, so every shape the server changes gets a new one. */
const bumped = Effect.fnUntraced(function* (element: Element, now: number) {
  const version = element['version']
  const next = {
    ...element,
    version: (typeof version === 'number' ? version : 0) + 1,
    versionNonce: yield* Random.nextIntBetween(1, 2 ** 31),
    updated: now,
  } satisfies Element

  return next
})

type Change = { readonly key: string; readonly value: Schema.Json; readonly from?: number; readonly held?: number }

/** One call that changes the panel all or nothing, as one connection of its own. */
const writeTogether = Effect.fn('whiteboard shared write')(function* (
  board: BoardSummary,
  changes: ReadonlyArray<Change>,
  write: { readonly client: string; readonly count: number },
) {
  const kernel = yield* Kernel
  if (!(yield* isLoaded(kernel, sharedPanelsSet.id))) return yield* needsPanels()
  if (changes.length > changeLimit)
    return yield* new BoardInputInvalid({
      message: `this call changes ${String(changes.length)} shapes and settings, more than the ${String(changeLimit)} one call can`,
      hint: 'split it into smaller calls',
    })

  return yield* kernel
    .invoke(sharedPanelsSet, { ...ownerOfBoard(board), kind: boardPanelKind, id: board.id, changes, together: true, write })
    .pipe(
      Effect.mapError(error =>
        storageFailure(
          `the drawing of this whiteboard could not be changed (${error.message})`,
          ('hint' in error ? error.hint : undefined) ?? 'try again; the drawing is unchanged',
        ),
      ),
    )
})

/** The keys of a call whose change gave way: another one was stored on them since the revision it was made on. */
const gaveWay = (
  changes: ReadonlyArray<Change>,
  answer: { readonly changes: ReadonlyArray<{ readonly saved: boolean; readonly entry: SharedPanelEntry }> },
) => {
  if (answer.changes.every(answered => answered.saved)) return []
  const moved = changes.flatMap((change, at) => {
    const answered = answer.changes[at]
    return change.from !== undefined && answered !== undefined && answered.entry.revision !== change.from ? [change.key] : []
  })
  // Nothing was saved: name what gave way, or every shape of the call when the store did not say which.
  const named = moved.length > 0 ? moved : changes.filter(change => change.from !== undefined).map(change => change.key)
  return named.map(key => key.slice(shapePrefix.length))
}

const summaryAfter = Effect.fnUntraced(function* (
  board: BoardSummary,
  revision: number,
  answer: { readonly changes: ReadonlyArray<{ readonly entry: SharedPanelEntry }> },
  elements: ReadonlyArray<Element>,
) {
  const now = yield* Clock.currentTimeMillis
  const summary: BoardSummary = {
    ...board,
    revision: answer.changes.reduce((newest, change) => Math.max(newest, change.entry.revision), revision),
    elementCount: SceneModel.liveCount(elements),
    updatedAt: now,
  }

  return summary
})

const stale = (currentRevision: number, names: ReadonlyArray<string>) =>
  new StaleBoardRevision({
    currentRevision,
    message:
      names.length === 0
        ? `this whiteboard changed since it was read (now revision ${String(currentRevision)})`
        : `these shapes changed since they were read, so nothing was changed: ${names.join(', ')} (the board is at revision ${String(currentRevision)})`,
    hint: 'read the board again and reapply the change to the current shapes',
  })

class ShapesMoved extends Data.TaggedError('ShapesMoved')<{ readonly names: ReadonlyArray<string> }> {}

/**
 * `whiteboard.draw` on a board drawn together: each new shape gets a place after the last one, and the shapes an
 * arrow ties to change with it, from the revision that was read, all in one call. When one of them changed meanwhile,
 * it reads again, three times at most, then changes nothing and names them.
 */
const drawShared = Effect.fn('whiteboard shared draw')(function* (board: BoardSummary, input: DrawInput) {
  const client = `whiteboard-${WallClock.randomId()}`
  const key = input.idempotencyKey === undefined ? undefined : drawPrefix + input.idempotencyKey
  // The receipt is written last, so its own revision completes the saved summary.
  const replay = (entry: SharedPanelEntry | undefined) => {
    if (entry === undefined || !isReceipt(entry.value) || entry.value.board.id !== board.id) return undefined
    return { board: { ...entry.value.board, revision: entry.revision }, ids: entry.value.ids }
  }
  let count = 0
  const attempt = Effect.gen(function* () {
    const entries = yield* entriesOfBoard(board)
    const now = yield* Clock.currentTimeMillis
    const receipt = key === undefined ? undefined : entries.find(entry => entry.key === key)
    const prior = replay(receipt)
    if (prior !== undefined && prior.board.updatedAt >= now - drawRetentionMs) return prior
    const revision = revisionOf(entries)
    if (input.expectedRevision !== undefined && revision !== input.expectedRevision) return yield* stale(revision, [])
    const stored = shapesOf(entries)
    const taken = input.shapes.find(shape => shape.id !== undefined && stored.has(shape.id))?.id
    if (taken !== undefined) return yield* shapeRefused({ _tag: 'DuplicateId', id: taken })
    const existing = inOrder(stored).elements
    const drawn = yield* SceneModel.draw({ existing, shapes: input.shapes, now }).pipe(Effect.mapError(shapeRefused))
    const added = drawn.elements.slice(existing.length)
    const tied = drawn.elements.slice(0, existing.length).filter((element, at) => element !== existing[at])
    const places = yield* placesAfter(existing, added.length)
    const changes: Array<Change> = [
      ...(yield* Effect.forEach(tied, element =>
        Effect.map(bumped(element, now), value => ({
          key: `${shapePrefix}${String(element['id'])}`,
          value,
          from: stored.get(String(element['id']))?.revision ?? 0,
        })),
      )),
      ...added.map((element, at) => ({ key: `${shapePrefix}${String(element['id'])}`, value: { ...element, index: places[at] ?? null }, from: 0 })),
    ]
    // Holding the last seen revision makes a concurrent retry give way as a whole. The client distinguishes even
    // identical answers, which the panel would otherwise treat as an unchanged value.
    if (key !== undefined)
      changes.push({
        key,
        held: receipt?.revision ?? 0,
        value: { client, board: { ...board, elementCount: SceneModel.liveCount(drawn.elements), updatedAt: now }, ids: [...drawn.ids] },
      })
    count += 1
    const answer = yield* writeTogether(board, changes, { client, count })
    if (key !== undefined) {
      const result = replay(answer.changes.at(-1)?.entry)
      if (result !== undefined && result.board.updatedAt >= now - drawRetentionMs) return result
    }
    const moved = gaveWay(changes, answer)
    if (moved.length > 0) return yield* new ShapesMoved({ names: moved.map(id => nameOf(id, drawn.elements)) })

    return { board: yield* summaryAfter(board, revision, answer, drawn.elements), ids: drawn.ids }
  })

  return yield* attempt.pipe(
    Effect.retry({ times: drawAttempts - 1, while: error => error._tag === 'ShapesMoved' }),
    Effect.catchTag('ShapesMoved', error =>
      Effect.fail(
        new BoardInputInvalid({
          message: `these shapes kept changing while the drawing was added, so nothing was drawn: ${error.names.join(', ')}`,
          hint: 'read the board again and draw once they are let go',
        }),
      ),
    ),
  )
})

/**
 * `whiteboard.update` on a board drawn together: it changes the shapes it is given and marks removed the ids it is
 * given, each from the revision it was read at; when one of them changed since, the whole call is refused with their names.
 */
const updateShared = Effect.fn('whiteboard shared update')(function* (board: BoardSummary, input: UpdateInput) {
  const entries = yield* entriesOfBoard(board)
  const revision = revisionOf(entries)
  const stored = shapesOf(entries)
  const { elements: existing, repairsFor } = inOrder(stored)
  const given = input.elements ?? []
  const removed = input.remove ?? []
  const ids = given.map(element => element['id'])
  const unnamed = ids.findIndex(id => typeof id !== 'string' || id === '')
  if (unnamed !== -1)
    return yield* new BoardInputInvalid({
      message: `element ${String(unnamed + 1)} has no \`id\``,
      hint: 'give every element its id, as whiteboard.read returns it',
    })
  const named = [...ids.map(String), ...removed]
  const twice = named.find((id, at) => named.indexOf(id) !== at)
  if (twice !== undefined)
    return yield* new BoardInputInvalid({ message: `the shape ${twice} is named twice in this call`, hint: 'change or remove each shape once per call' })
  const missing = removed.find(id => !stored.has(id))
  if (missing !== undefined) return yield* shapeRefused({ _tag: 'UnknownShape', id: missing })
  const excluded = new Set(named)
  const repairs = repairsFor(given).filter(shape => !excluded.has(String(shape['id'])))
  const changedSince = named.filter(id => (stored.get(id)?.revision ?? 0) > input.expectedRevision)
  if (changedSince.length > 0)
    return yield* stale(
      revision,
      changedSince.map(id => nameOf(id, existing)),
    )

  const now = yield* Clock.currentTimeMillis
  const fresh = given.filter(element => typeof element['index'] !== 'string' && !stored.has(String(element['id'])))
  const places = yield* placesAfter(existing, fresh.length)
  const freshPlace = new Map(fresh.map((element, at) => [String(element['id']), places[at] ?? null]))
  const changed = yield* Effect.forEach(given, element => {
    const id = String(element['id'])
    const before = stored.get(id)
    const index = typeof element['index'] === 'string' ? element['index'] : (before?.element['index'] ?? freshPlace.get(id) ?? null)
    return Effect.map(bumped({ ...element, index }, now), value => ({ key: `${shapePrefix}${id}`, value, from: before?.revision ?? 0 }))
  })
  const gone = yield* Effect.forEach(
    removed.flatMap(id => {
      const before = stored.get(id)
      return before === undefined ? [] : [{ id, before }]
    }),
    ({ id, before }) =>
      Effect.map(bumped({ ...before.element, isDeleted: true }, now), value => ({ key: `${shapePrefix}${id}`, value, from: before.revision })),
  )
  const settings = yield* valuesOfScene(board, { elements: [], appState: input.appState ?? {}, files: input.files ?? {} })
  const pinned = repairs.map(value => {
    const id = String(value['id'])
    return { key: shapePrefix + id, value, from: stored.get(id)?.revision ?? 0 }
  })
  const changes: ReadonlyArray<Change> = [...changed, ...gone, ...pinned, ...settings]
  const after = new Map(existing.map(element => [String(element['id']), element]))
  for (const change of [...changed, ...gone]) if (isElement(change.value)) after.set(change.key.slice(shapePrefix.length), change.value)
  if (changes.length === 0) return yield* summaryAfter(board, revision, { changes: [] }, [...after.values()])

  const answer = yield* writeTogether(board, changes, { client: `whiteboard-${WallClock.randomId()}`, count: 1 })
  const moved = gaveWay(changes, answer)
  if (moved.length > 0)
    return yield* stale(
      revisionOf(answer.changes.map(change => change.entry)),
      moved.map(id => nameOf(id, existing)),
    )

  return yield* summaryAfter(board, revision, answer, [...after.values()])
})

/** What the whiteboard plugin needs of a board drawn together: its drawing read and changed, its first open, its panel. */
export class SharedBoard {
  // sharedPanels.get batches values but omits key revisions. Read the feed without loading picture artifacts.
  static readonly summary = Effect.fn('whiteboard shared summary')(function* (board: BoardSummary) {
    const entries = yield* entriesOfBoard(board)
    const elements = [...shapesOf(entries).values()].map(shape => shape.element)

    return { ...board, revision: revisionOf(entries), elementCount: SceneModel.liveCount(elements) }
  })

  static readonly scene = sharedScene
  static readonly draw = drawShared
  static readonly update = updateShared
  static readonly open = openBoard
  static readonly panel = boardPanel
}
