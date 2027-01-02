import { CaptureUpdateAction, Excalidraw, loadFromBlob, restoreElements, serializeAsJSON } from '@excalidraw/excalidraw'
import editorStyles from '@excalidraw/excalidraw/index.css?inline'
import { artifactsGet, artifactsPut } from '@notrecode/artifacts/contracts'
import { KernelClient } from '@notrecode/web-plugin/client'
import { describeError } from '@notrecode/web-plugin/errors'
import { type FollowedIn, followedIn, type Looking, openSharedPanel, type SharedPanel } from '@notrecode/web-plugin/shared-panel'
import { Duration, Effect, Equal, Queue, Schema, Stream } from 'effect'
import { type ComponentProps, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { PanelPlace } from '@notrecode/runtime-contracts/shared-panel-feed'
import { boardPanelKind, whiteboardOpen, whiteboardRead } from '../contracts.ts'
import { drawingOrder } from '../order.ts'
import { mergeShape } from '../merge.ts'
import { openOrLook } from '../open-board.ts'
import { type Cursors, drawCursors } from './cursors.ts'
import { type Collaborator, type EditorView, Lookers } from './lookers.ts'

/**
 * The Excalidraw editor bound to one board: its own chunk with React, loaded the first time a board opens, so the page
 * and the boards list never carry it. Ported from `@dshfiles/whiteboard` `src/editor/entry.tsx` (MIT). The board is the
 * values of one shared panel, a shape each (plans/work/pages-that-remember.md, "Slice 2 in detail"): a shape this person
 * changed is sent when it is let go, the changes of one edit together; what is stored is put into the editor outside
 * this person's undo, and Excalidraw's version numbers decide nothing (the store does, "Which change stays"). Selection,
 * scroll and zoom are not changes. A board that cannot be drawn on together opens to look at only.
 */

export type CanvasEvent =
  | { readonly _tag: 'Loaded'; readonly title: string; readonly revision: number }
  | { readonly _tag: 'Saving' }
  | { readonly _tag: 'Saved'; readonly revision: number }
  | { readonly _tag: 'Conflict'; readonly revision: number }
  | { readonly _tag: 'Failed'; readonly message: string }
  /** The board opened to look at only: nothing failed, the person may not draw. */
  | { readonly _tag: 'LookOnly'; readonly message: string }

const sendDelay = Duration.millis(150)
const shapePrefix = 'shape:'
const filePrefix = 'file:'
const backgroundKey = 'view:background'

const Element = Schema.Record(Schema.String, Schema.Json)
type Element = typeof Element.Type
const isElement = Schema.is(Element)
/** An editor element is plain data; it decodes into a value of the panel once, here. */
const decodeElement = Schema.decodeUnknownOption(Schema.fromJsonString(Element))
const FileValue = Schema.Struct({ artifact: Schema.NonEmptyString, mimeType: Schema.NonEmptyString })
const isFile = Schema.is(FileValue)

/** The editor's own element, state and file types, as its serializer takes them. */
type Serialized = Parameters<typeof serializeAsJSON>
/** An editor element with the fields this canvas reads, whether or not the editor's element types resolve. */
type EditorShape = Serialized[0][number] & { readonly id: string; readonly version: number; readonly versionNonce: number }
/** A picture the editor holds. */
type EditorFiles = Readonly<Record<string, { readonly mimeType: string; readonly dataURL: string }>>

/** What `loadFromBlob` resolves to: Excalidraw's restored scene, handed back to the editor untouched. */
interface RestoredScene {
  readonly elements: ReadonlyArray<Serialized[0][number]>
  readonly appState: Serialized[1]
  readonly files: Serialized[2]
}

/** The editor calls this canvas makes. */
interface EditorApi {
  readonly setViewport: (options: {
    readonly target: Serialized[0] | { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
    readonly fit: 'contain'
    readonly offsets?: { readonly ui: true }
    readonly animation: false
  }) => void
  readonly updateScene: (scene: {
    readonly elements?: Serialized[0]
    readonly appState?: { readonly viewBackgroundColor: string }
    readonly collaborators?: ReadonlyMap<string, Collaborator>
    readonly captureUpdate: (typeof CaptureUpdateAction)['NEVER']
  }) => void
  readonly getSceneElementsIncludingDeleted: () => Serialized[0]
  readonly getAppState: () => Serialized[1]
  readonly getFiles: () => Serialized[2]
  readonly addFiles: (files: ReadonlyArray<{ readonly id: string; readonly mimeType: string; readonly dataURL: string; readonly created: number }>) => void
}

/**
 * The shapes in this person's hand: dragged, resized, turned, being drawn or their text open. Excalidraw's own guard
 * knows only two of these, so the canvas notes them itself.
 */
const inHand = (state: Serialized[1]) => {
  const moving = state.selectedElementsAreBeingDragged || state.isResizing || state.isRotating
  const ids = new Set(moving ? Object.keys(state.selectedElementIds) : [])
  for (const element of [state.newElement, state.editingTextElement, state.resizingElement]) if (element !== null) ids.add(element.id)

  return ids
}

const versionOf = (version: Schema.Json | number | undefined, nonce: Schema.Json | number | undefined) => `${String(version)}:${String(nonce)}`
const dataUrl = /^data:([\w.+-]+\/[\w.+-]+);base64,(.+)$/su

/** The shapes of the panel by their place in the drawing order, as the editor draws them. */
const shapesOf = (values: Readonly<Record<string, Schema.Json>>) =>
  drawingOrder(Object.entries(values).flatMap(([key, value]) => (key.startsWith(shapePrefix) && isElement(value) ? [value] : [])))

/**
 * The page's bare form controls (`packages/design/src/preset.ts`) draw their own box, tick and dot, and Excalidraw lays
 * an invisible native input over the switch or choice it draws itself: without this reset the export dialog showed both.
 * It precedes the editor's sheet and weighs what its lightest input rule does, so every rule of Excalidraw's still wins.
 * The dialogs are drawn on `body`, outside the canvas, under a container that carries the `excalidraw` class too.
 */
const pageControlsReset = ['', '::before']
  .map(part => `.excalidraw :is(input:not([class]), textarea:not([class]), input[type="checkbox"], input[type="radio"])${part} { all: revert }`)
  .join('\n')

/**
 * A phone in view mode draws Excalidraw's own pencil to leave it (`disable-view-mode`), and no prop hides it. A board
 * opened to look at only keeps the editor in view mode whatever that press does, so the pencil would be a dead button
 * beside the notice saying you may not draw: hidden there by its class, and only there.
 */
const lookOnlyReset = '[data-board-look-only] .excalidraw .disable-view-mode { display: none }'

/**
 * A board's tools are its floor on a phone (`--notre-phone-floor`, read by presence's `follow-frame.ts`): follow mode's
 * tag stands above Excalidraw's bottom row (its toolbar and the notes stacked over it) instead of over its pen and shapes.
 */
const phoneFloor = '.excalidraw .App-bottom-bar { anchor-name: --notre-phone-floor }'

/**
 * Who else points where, drawn by the board itself (`./cursors.ts`): Excalidraw paints a collaborator's cursor and name in
 * a pale colour it picks whoever the person is, so the board draws both, above its canvas (z-index 1 and 2) and under its
 * tools. A move eases in over a tenth of a second, at the eight updates a second presence sends; never for a person who
 * asked for less motion.
 */
const cursorStyles = [
  '[data-board-cursors] { position: absolute; inset: 0; z-index: 3; overflow: hidden; pointer-events: none }',
  '[data-board-cursor] { position: absolute; top: 0; left: 0; transition: transform 120ms linear; will-change: transform }',
  '[data-board-cursor] svg { position: absolute; top: -2px; left: -2px; display: block; overflow: visible }',
  '[data-board-cursor] .board-cursor-halo { fill: #ffffff; stroke: #ffffff; stroke-linejoin: round }',
  '[data-board-cursor] .board-cursor-arrow { fill: var(--board-cursor-fill); stroke: var(--board-cursor-fill); stroke-linejoin: round }',
  '[data-board-cursor] .board-cursor-name { position: absolute; top: 14px; left: 10px; padding: 2px 6px; border-radius: 6px; background: var(--board-cursor-fill); color: var(--board-cursor-ink); font-size: 12px; font-weight: 600; line-height: 16px; white-space: nowrap; box-shadow: 0 0 0 2px #ffffff }',
  '@media (prefers-reduced-motion: reduce) { [data-board-cursor] { transition: none } }',
].join('\n')

const themeOf = (): 'light' | 'dark' => (globalThis.document?.documentElement.getAttribute('data-scheme') === 'dark' ? 'dark' : 'light')

/** The editor's style element, while a board is open. */
const editorStyle = Effect.acquireRelease(
  // The page keeps one atomic stylesheet (`cssCodeSplit: false`, `test/styles.test.ts`), so the editor's own CSS rides in
  // this lazy chunk as text and is a style element only while a board is open, never a second stylesheet of the page's.
  Effect.sync(() => {
    const style = document.createElement('style')
    style.dataset['whiteboardEditor'] = ''
    style.textContent = `${pageControlsReset}\n${editorStyles}\n${lookOnlyReset}\n${phoneFloor}\n${cursorStyles}`
    document.head.append(style)
    return style
  }),
  style => Effect.sync(() => style.remove()),
)

/** Excalidraw's own `restore()` fills any field an agent's JSON left out. */
const restored = (scene: { readonly elements: ReadonlyArray<Element>; readonly appState: object; readonly files: object }) =>
  loadFromBlob(new Blob([JSON.stringify({ type: 'excalidraw', version: 2, source: 'notrecode', ...scene })], { type: 'application/json' }), null, null)

type EditorProps = ComponentProps<typeof Excalidraw>

/** Draws the editor; `again` draws it with props that changed since, as whom it follows. */
const mount = (element: globalThis.Element, props: EditorProps, leave: Effect.Effect<void>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const root = createRoot(element)
      root.render(createElement(Excalidraw, props))
      return { root, again: (changed: Partial<EditorProps>) => root.render(createElement(Excalidraw, { ...props, ...changed })) }
    }),
    ({ root }) =>
      Effect.andThen(
        leave,
        Effect.sync(() => root.unmount()),
      ),
  )

export const bindCanvas = Effect.fnUntraced(function* (input: {
  readonly client: KernelClient['Service']
  readonly boardId: string
  readonly element: globalThis.Element
  readonly emit: (event: CanvasEvent) => void
}) {
  const opened = yield* openOrLook(input.client.invoke(whiteboardOpen, { boardId: input.boardId }))
  yield* editorStyle
  if (!opened.shared) {
    const board = yield* input.client.invoke(whiteboardRead, { boardId: input.boardId })
    input.emit({ _tag: 'Loaded', title: board.board.title, revision: board.board.revision })
    input.emit({ _tag: 'LookOnly', message: opened.notice ?? 'This board opens to look at only.' })
    input.element.setAttribute('data-board-look-only', '')
    const initialData = restored(board.scene).then((scene: RestoredScene) => ({ ...scene, scrollToContent: true }))
    yield* mount(input.element, { initialData, name: board.board.title, theme: themeOf(), viewModeEnabled: true }, Effect.void)
    return
  }

  const panel: SharedPanel = yield* openSharedPanel({
    ...(opened.thread === undefined ? {} : { thread: opened.thread }),
    ...(opened.project === undefined ? {} : { project: opened.project }),
    kind: boardPanelKind,
    id: input.boardId,
    startsFrom: shapePrefix,
    merge: ({ mine, was, kept }) => mergeShape({ mine, was, kept }),
    look: true,
  }).pipe(Effect.provideService(KernelClient, input.client))

  /** What the editor and the panel agree on, per shape and picture: a change is sent only when it differs from it. */
  const known = new Map<string, string>()
  const knownFiles = new Set<string>()
  let background: string | undefined
  /** The shapes changed here and not sent yet; an edit made while sending waits for the next one. */
  let pending = new Map<string, Schema.Json>()
  let editor: EditorApi | undefined
  /** Where the others point, drawn over the editor once it is drawn (`./cursors.ts`). */
  let cursors: Cursors | undefined
  let order = drawingOrder([])
  let latest: Readonly<Record<string, Schema.Json>> | undefined

  const fail = (error: unknown, what: string) => Effect.sync(() => input.emit({ _tag: 'Failed', message: `${what}: ${describeError(error)}` }))

  /** Pictures of the panel the editor does not have yet, from the file store. */
  const fetchFiles = (values: Readonly<Record<string, Schema.Json>>) =>
    Effect.forEach(
      Object.entries(values).flatMap(([key, value]) =>
        key.startsWith(filePrefix) && isFile(value) && !knownFiles.has(key.slice(filePrefix.length)) ? [[key.slice(filePrefix.length), value] as const] : [],
      ),
      ([id, picture]) => {
        knownFiles.add(id)
        return input.client.invoke(artifactsGet, { id: picture.artifact, include: 'base64' }).pipe(
          Effect.map(stored =>
            stored.base64 === null ? [] : [{ id, mimeType: picture.mimeType, dataURL: `data:${picture.mimeType};base64,${stored.base64}`, created: 0 }],
          ),
          // A picture that is not in the store any more shows as Excalidraw's placeholder, as one still on its way does.
          Effect.orElseSucceed(() => []),
        )
      },
      { concurrency: 4 },
    ).pipe(Effect.map(found => found.flat()))

  /**
   * What is stored, with this person's unsent changes on top (what the panel shows), into the editor, never into this
   * person's undo. A shape in the hand stays as it is until it is let go; a shape only drawn here and not sent yet stays.
   */
  const apply = Effect.fnUntraced(function* (values: Readonly<Record<string, Schema.Json>>) {
    if (editor === undefined) return
    const hand = inHand(editor.getAppState())
    const local = new Map<string, EditorShape>()
    for (const element of editor.getSceneElementsIncludingDeleted() as ReadonlyArray<EditorShape>) local.set(element.id, element)
    order = shapesOf(values)
    // SAFETY: the panel holds editor elements as JSON (`valueOf` on the server checks their id and place), and
    // `restoreElements` fills any field a stored shape lacks, as it does for a file.
    const stored = restoreElements(order.elements as unknown as Parameters<typeof restoreElements>[0], null)
    const elements = stored.map((shape: EditorShape) => {
      const own = local.get(shape.id)
      local.delete(shape.id)
      if (
        own !== undefined &&
        (hand.has(shape.id) || (own.index === shape.index && versionOf(own.version, own.versionNonce) === versionOf(shape.version, shape.versionNonce)))
      )
        return own
      // The repairs `restoreElements` made are not a change of this person's: they are not sent back.
      known.set(shape.id, versionOf(shape.version, shape.versionNonce))
      return shape
    })
    const color = values[backgroundKey]
    background = typeof color === 'string' ? color : background
    editor.updateScene({
      elements: [...elements, ...local.values()],
      ...(typeof color === 'string' ? { appState: { viewBackgroundColor: color } } : {}),
      captureUpdate: CaptureUpdateAction.NEVER,
    })
    const files = yield* fetchFiles(values)
    if (files.length > 0) editor.addFiles(files)
  })

  const send = Effect.suspend(() => {
    if (pending.size === 0) return Effect.void
    const edits = [...pending.values()].filter(isElement)
    for (const shape of order.repairsFor(edits)) {
      const key = shapePrefix + String(shape['id'])
      if (!pending.has(key)) pending.set(key, shape)
    }
    const changes = [...pending]
    pending = new Map()
    return changes.length === 1 && changes[0] !== undefined ? panel.set(changes[0][0], changes[0][1]) : panel.setTogether(changes)
  })

  /** A new picture goes into the file store, held for as long as the board is there, then into the panel. */
  const keepFile = Effect.fnUntraced(function* (id: string, file: { readonly mimeType: string; readonly dataURL: string }) {
    const found = dataUrl.exec(file.dataURL)
    if (found === null) return
    const stored = yield* input.client.invoke(artifactsPut, {
      base64: found[2] ?? '',
      mediaType: file.mimeType,
      name: `whiteboard-${id}`,
      holder: `whiteboard:${input.boardId}`,
      ...(opened.thread === undefined ? {} : { thread: opened.thread }),
    })

    yield* panel.set(`${filePrefix}${id}`, { artifact: stored.id, mimeType: file.mimeType })
  })

  const edits = yield* Queue.unbounded<void>()
  const files = yield* Queue.unbounded<readonly [string, { readonly mimeType: string; readonly dataURL: string }]>()
  yield* Stream.fromQueue(edits).pipe(
    Stream.debounce(sendDelay),
    Stream.runForEach(() => send),
    Effect.forkScoped,
  )
  yield* Stream.fromQueue(files).pipe(
    Stream.runForEach(([id, file]) => keepFile(id, file).pipe(Effect.catch(error => fail(error, 'A picture is not kept')))),
    Effect.forkScoped,
  )

  // The first values make the editor's first scene; each later change is put into it.
  const first = yield* panel.values.pipe(
    Stream.filter(each => each.loaded),
    Stream.runHead,
  )
  const values = first._tag === 'Some' ? first.value.values : {}
  order = shapesOf(values)
  for (const shape of order.elements) known.set(String(shape['id']), versionOf(shape['version'], shape['versionNonce']))
  const color = values[backgroundKey]
  background = typeof color === 'string' ? color : undefined
  const pictures = yield* fetchFiles(values)
  input.emit({ _tag: 'Loaded', title: opened.board.title, revision: opened.board.revision })
  yield* panel.values.pipe(
    Stream.filter(each => each.loaded && !Equal.equals(each.values, latest)),
    Stream.runForEach(each => {
      latest = each.values
      return apply(each.values)
    }),
    Effect.forkScoped,
  )
  yield* panel.notice.pipe(
    Stream.runForEach(notice =>
      Effect.sync(() => input.emit(notice === null ? { _tag: 'Saved', revision: opened.board.revision } : { _tag: 'Failed', message: notice.text })),
    ),
    Effect.forkScoped,
  )

  /** Where this person is on the board, for the others: sent when it changed, ten times a second at most by the panel. */
  const places = yield* Queue.sliding<PanelPlace>(1)
  yield* Stream.fromQueue(places).pipe(Stream.runForEach(panel.show), Effect.forkScoped)
  let pointer: { readonly x: number; readonly y: number } | undefined
  let told = ''
  const tell = (state: EditorView) => {
    const place = Lookers.placeOf(state, pointer)
    const text = JSON.stringify(place)
    if (text === told) return
    told = text
    Queue.offerUnsafe(places, place)
  }

  /** The view this person follows, while they follow one: its part of the board fills theirs. */
  let following: { readonly socketId: string; readonly username: string } | null = null
  let redraw: ((changed: Partial<EditorProps>) => void) | undefined
  const follow = (next: typeof following) => {
    if (following?.socketId === next?.socketId) return
    following = next
    // Whom the canvas follows, readable as data (golden rule 12): Excalidraw marks only the face in its own list.
    if (next === null) input.element.removeAttribute('data-board-following')
    else input.element.setAttribute('data-board-following', next.username)
    // SAFETY: Excalidraw brands its socket ids; the panel's sessions are the ids this canvas gave its collaborators.
    redraw?.({ userToFollow: next as EditorProps['userToFollow'] })
    showFollowed()
  }
  /**
   * Who else looks, kept: the list heard first may come before the editor is drawn or its scene loaded, and nothing is
   * heard again until somebody moves, so the editor is given it again once it is ready.
   */
  let looking: ReadonlyMap<string, Collaborator> = new Map()
  const drawLooking = () => editor?.updateScene({ collaborators: looking, captureUpdate: CaptureUpdateAction.NEVER })
  /**
   * Who the page follows (the shell's follow mode), while they are on this board: the canvas follows their view as if it
   * had been pressed in the list of who is here, and lets go when the page stops following or they leave the board.
   */
  let pageFollows: FollowedIn | null = null
  let people: ReadonlyArray<Looking> = []
  /**
   * Draws each other person's cursor where the board now shows the point they told, at the colour of their palette. It
   * waits for the editor to say where its board is: placed from no state at all, a cursor lands outside the canvas.
   */
  const placeCursors = (state: EditorView | undefined) => {
    if (state === undefined) return
    cursors?.place(people, state)
  }
  /** The editor's own size, as it last said it: a fit made before the editor knows its new size lands wrong. */
  let size = ''
  /**
   * The followed one's part of the board, fitted into this canvas: when they move, when the follow starts, once the scene
   * is drawn (its first fit shows the whole drawing) and when this canvas changes size. A phone's board tab follows
   * while out of sight, at no size, and is fitted again once it is brought forward (^pgphn4vw).
   */
  const showFollowed = () => {
    // Before the editor said its size (`''`), or at none, a fit lands wrong: the next size it says fits again.
    if (following === null || size === '' || size.startsWith('0x') || size.endsWith('x0')) return
    const shown = Lookers.followedView(people, following.socketId)
    if (shown._tag === 'View') editor?.setViewport({ target: shown.view, fit: 'contain', animation: false })
  }
  const followPage = () => {
    if (pageFollows === null || pageFollows.id !== input.boardId) return
    const view = Lookers.viewOf(people, pageFollows.participant)
    follow(view === undefined ? null : { socketId: view.session, username: view.name ?? Lookers.nameless })
  }
  yield* followedIn(boardPanelKind).pipe(
    Stream.runForEach(followed =>
      Effect.sync(() => {
        // Following goes when the page no longer follows anybody on this board (another board, nobody, or no board).
        const leftBoard = pageFollows?.id === input.boardId && followed?.id !== input.boardId
        pageFollows = followed
        if (followed?.id === input.boardId) followPage()
        else if (leftBoard) follow(null)
      }),
    ),
    Effect.forkScoped,
  )
  yield* panel.people.pipe(
    Stream.runForEach(heard =>
      Effect.sync(() => {
        people = heard
        looking = Lookers.collaboratorsOf(heard)
        drawLooking()
        placeCursors(editor?.getAppState())
        followPage()
        if (following === null) return
        const shown = Lookers.followedView(heard, following.socketId)
        if (shown._tag === 'Gone') follow(null)
        else showFollowed()
      }),
    ),
    Effect.forkScoped,
  )
  // Acting on the board ends following: a press or a wheel, never the view the canvas moved while following.
  const stopFollowing = () => follow(null)
  input.element.addEventListener('wheel', stopFollowing, { passive: true })
  /**
   * Whether the event being handled now is the person's own: Excalidraw also asks to stop following when it scrolls by
   * itself (a scene loading, a panel resizing), and only a press, a key or a wheel of the person's ends it.
   */
  let ownInput = false
  const markInput = () => {
    ownInput = true
    queueMicrotask(() => {
      ownInput = false
    })
  }
  const inputs = ['pointerdown', 'pointerup', 'click', 'keydown', 'wheel'] as const
  for (const name of inputs) input.element.addEventListener(name, markInput, { capture: true, passive: true })
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      input.element.removeEventListener('wheel', stopFollowing)
      for (const name of inputs) input.element.removeEventListener(name, markInput, { capture: true })
    }),
  )

  let fitted = false
  const initialData = restored({
    elements: order.elements,
    appState: background === undefined ? {} : { viewBackgroundColor: background },
    files: Object.fromEntries(pictures.map(each => [each.id, each])),
  }).then((scene: RestoredScene) => ({ elements: scene.elements, appState: scene.appState, files: scene.files, scrollToContent: true }))
  const mounted = yield* mount(
    input.element,
    {
      initialData,
      // The file name an export starts from.
      name: opened.board.title,
      theme: themeOf(),
      onExcalidrawAPI: (api: EditorApi | null) => {
        editor = api ?? undefined
        // The others may already be known before the editor says where its board is.
        placeCursors(editor?.getAppState())
      },
      // Lists who is here, where following one starts; the cursors themselves are drawn over it (`./cursors.ts`).
      isCollaborating: true,
      onPointerUpdate: (payload: Parameters<NonNullable<EditorProps['onPointerUpdate']>>[0]) => {
        pointer = { x: payload.pointer.x, y: payload.pointer.y }
        if (editor !== undefined) tell(editor.getAppState())
      },
      onPointerDown: stopFollowing,
      onUserFollow: (payload: Parameters<NonNullable<EditorProps['onUserFollow']>>[0]) => {
        if (payload.action === 'FOLLOW') follow({ socketId: payload.userToFollow.socketId, username: payload.userToFollow.username })
        else if (ownInput) follow(null)
      },
      onChange: (elements: Serialized[0], appState: Serialized[1], editorFiles: Serialized[2]) => {
        tell(appState)
        // A scroll, a zoom or a new size moves the board under every cursor: they are put where it now is.
        placeCursors(appState)
        const sized = `${String(appState.width)}x${String(appState.height)}`
        if (sized !== size) {
          size = sized
          if (fitted) showFollowed()
        }
        // The first change is the restored scene arriving: fit the whole drawing, a phone's 390 px included, clear of the toolbars.
        if (!fitted && editor !== undefined && elements.length > 0) {
          fitted = true
          editor.setViewport({ target: elements, fit: 'contain', offsets: { ui: true }, animation: false })
          drawLooking()
          showFollowed()
          // The repairs Excalidraw made while loading are not a change of this person's: they are not sent.
          for (const element of elements) known.set(element.id, versionOf(element.version, element.versionNonce))
        }
        const hand = inHand(appState)
        for (const element of elements) {
          const id = String(element.id)
          const version = versionOf(element.version, element.versionNonce)
          if (known.get(id) === version || hand.has(id)) continue
          const value = decodeElement(JSON.stringify(element))
          if (value._tag === 'None') continue
          known.set(id, version)
          pending.set(`${shapePrefix}${id}`, value.value)
        }
        const color = appState.viewBackgroundColor
        if (color !== undefined && color !== background) {
          background = color
          pending.set(backgroundKey, color)
        }
        // SAFETY: Excalidraw's files are records of a MIME type and a data URL; its own types do not resolve on every host.
        for (const [id, file] of Object.entries(editorFiles as EditorFiles)) {
          if (knownFiles.has(id)) continue
          knownFiles.add(id)
          Queue.offerUnsafe(files, [id, { mimeType: file.mimeType, dataURL: file.dataURL }])
        }
        if (pending.size > 0) Queue.offerUnsafe(edits, undefined)
      },
    },
    // Leaving the board sends what is still waiting; the panel's session saves it.
    send,
  )
  redraw = mounted.again
  // After the editor drew its own tree into the same element, so the layer sits over the canvas and under the tools.
  cursors = drawCursors(input.element)
  yield* Effect.addFinalizer(() => Effect.sync(() => cursors?.remove()))
  placeCursors(editor?.getAppState())
})
