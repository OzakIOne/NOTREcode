import { DraftQuestions } from './draft-questions.ts'
/** The composer's other mention picker. Like the @ list it owns only its empty host and edits through the editor. */
import { Clock, Deferred, Effect, Schema, Stream } from 'effect'
import { css } from '@notrecode/design/css'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Mentions } from '@notrecode/runtime-contracts/mention-tokens'
import { HostCall } from '@notrecode/web-plugin/host-call'
import { KernelClient } from '@notrecode/web-plugin/client'
import { ThreadGuesses } from '@notrecode/web-plugin/thread-guesses'
import type { ComposerEditor } from './composer-editor.ts'
import { DraftNameIndex } from './draft-name-index.ts'
import type { ThingMark } from './draft-names.ts'

const styles = {
  drawer: css.class({
    paddingInline: 1.5,
    paddingBlock: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    fontSize: 'sm',
    color: 'fg',
  }),
  top: css.class({ display: 'flex', alignItems: 'flex-start', gap: 1.5, $raw: { lineHeight: '20px' } }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1.5 }),
  controls: css.class({ display: 'flex', alignItems: 'center', gap: 1, marginInlineStart: 'auto', whiteSpace: 'nowrap', fontSize: 'xs', color: 'fg-muted' }),
  question: css.class({ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }),
  item: css.class({
    color: 'fg-muted',
    fontSize: 'xs',
    display: 'block',
    overflowWrap: 'anywhere',
    marginInlineStart: 'auto',
  }),
  button: css.class({
    fontSize: 'sm',
    border: 0,
    cursor: 'pointer',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    minWidth: '30px',
    minHeight: '30px',
    paddingInline: 2,
    borderRadius: 'md',
    phone: { minWidth: '44px', minHeight: '44px' },
    '&[data-draft-name="next"], &[data-draft-name="close"]': { paddingInlineEnd: 0, textAlign: 'right', fontSize: 'md' },
    '&[data-draft-name="close"]': { display: 'flex', justifyContent: 'flex-end', alignItems: 'flex-start', paddingBlock: 0, $raw: { lineHeight: '20px' } },
    _hover: { backgroundColor: 'bg-hover' },
    '&[data-draft-name="yes"]': { backgroundColor: 'success-subtle', color: 'success-ink', fontWeight: 'medium' },
  }),
}
const Paths = Schema.Struct({ paths: Schema.Array(Schema.String) })
const highlight = 'notre-draft-name'

/** One catalogue read on first use, scoped to this checkout. No query or draft goes to the server. */
const catalogue = (thread: string, project: string, host: string) => {
  const input = DraftQuestions.fileInput(thread, project)
  if (input === null) return Effect.succeed<ReadonlyArray<string>>([])
  return KernelClient.use(client => HostCall.call(client, { host: thread ? '' : host, operation: 'fs.mentions', input, readOnly: true })).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Paths)),
    Effect.map(result => result.paths),
    Effect.catch(() => Effect.succeed<ReadonlyArray<string>>([])),
  )
}
type Action = 'yes' | 'no' | 'back' | 'next' | 'close' | 'ask'
const button = (action: Action, label: string, press: (action: Action) => void, accessible = label) => {
  const node = document.createElement('button')
  node.type = 'button'
  node.dataset.draftName = action
  node.className = styles.button
  node.textContent = label
  node.setAttribute('aria-label', accessible)
  node.onmousedown = event => event.preventDefault()
  node.onclick = () => press(action)
  return node
}

export const bindDrawer = (host: HTMLElement, field: ComposerEditor) =>
  Stream.callback<never, never, KernelClient>(() =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const thread = host.dataset.thread ?? ''
      const manual = host.dataset.mode === 'press'
      const controller = new AbortController()
      const { signal } = controller
      let range: Range | undefined
      const paint = (mark?: ThingMark) => {
        if (!globalThis.CSS?.highlights) return
        const registry = CSS.highlights
        const marks = registry.get(highlight) ?? new Highlight()
        if (range) marks.delete(range)
        range = mark && field.draftRange(mark.start, mark.end)
        if (range) marks.add(range)
        if (marks.size) registry.set(highlight, marks)
        else registry.delete(highlight)
      }
      const titles = new Map<string, number>()
      const recent = () => {
        const rows = ThreadGuesses.recent.current().filter(row => row.id !== thread)
        titles.clear()
        for (const row of rows) titles.set(row.id, row.updatedAt)
        return rows
      }
      let index: DraftNameIndex | undefined
      let choice = 0
      let activeStart = -1
      let active = ''
      let drawn = ''
      let requested = false
      const { asked, dismissed } = DraftQuestions.forEditor(field, thread)
      /** What a press skips: the names already answered, until every name was and the next press starts over. */
      const answered = new Set(dismissed)
      const answer = (id: string) => {
        dismissed.add(id)
        answered.add(id)
      }
      const clear = () => {
        paint()
        host.replaceChildren()
        drawn = ''
        active = ''
        choice = 0
      }
      const reset = () => {
        clear()
        requested = false
        asked.clear()
        dismissed.clear()
        answered.clear()
      }
      const render = () => {
        if (signal.aborted || field.composing) return
        const from = field.value
        if (!from) {
          reset()
          return
        }
        if (manual && !requested) {
          if (drawn !== 'ask') {
            clear()
            host.append(
              button('ask', 'Check names', () => {
                if (field.composing || signal.aborted) return
                field.focus({ preventScroll: true })
                requested = true
                start()
                render()
              }),
            )
            drawn = 'ask'
          }
          return
        }
        const key = (mark: ThingMark) => DraftQuestions.key(mark, from)
        const continuing = (item: ThingMark) => active !== '' && item.start === activeStart && (key(item).startsWith(active) || active.startsWith(key(item)))
        const marks = (index?.read(from) ?? []).filter((item): item is ThingMark => item.kind === 'thread' || item.kind === 'file')
        let mark: ThingMark | undefined
        if (manual) {
          mark = marks.find(item => !answered.has(key(item)))
          if (!mark && !index?.pending) {
            answered.clear()
            mark = marks[0]
          }
        } else mark = marks.find(item => !dismissed.has(key(item)) && (asked.size < 2 || asked.has(key(item)) || continuing(item)))
        if (!mark) {
          clear()
          if (manual && requested) {
            const status = document.createElement('span')
            status.className = styles.item
            status.setAttribute('role', 'status')
            status.textContent = index?.pending ? 'Checking names…' : 'No matching names'
            host.append(status)
          }
          return
        }
        const id = key(mark)
        if (!manual && continuing(mark)) asked.delete(active)
        activeStart = mark.start
        if (active !== id) {
          choice = 0
          active = id
        }
        if (!manual) asked.add(id)
        paint(mark)
        const thing = mark.options[choice] ?? mark.options[0]
        if (!thing) return
        const revision = JSON.stringify([from.slice(mark.start, mark.end), thing.id, mark.start, mark.end, mark.options])
        if (drawn === revision) return
        drawn = revision
        const count = mark.options.length
        const press = (action: Action) => {
          const text = field.value
          if (signal.aborted || !DraftQuestions.canPress(field.composing, text.slice(mark.start, mark.end), from.slice(mark.start, mark.end))) {
            render()
            return
          }
          field.focus({ preventScroll: true })
          if (action === 'back' || action === 'next' || (action === 'no' && choice + 1 < count)) {
            choice = (choice + (action === 'back' ? -1 : 1) + count) % count
          } else {
            if (manual) requested = false
            answer(id)
            clear()
            if (action === 'yes') {
              const tail = text.slice(mark.end)
              const token = Mentions.token({ kind: thing.kind, target: thing.id }) + (!tail || !/^\s/u.test(tail) ? ' ' : '')
              const value = text.slice(0, mark.start) + token + tail
              field.draftEdits = [{ from: text, value, at: { start: mark.start, end: mark.end, caret: mark.start + token.length } }]
              field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }))
            }
          }
          render()
        }
        const drawer = document.createElement('div')
        drawer.dataset.part = 'draft-names'
        drawer.className = styles.drawer
        const top = document.createElement('div')
        top.className = styles.top
        const question = document.createElement('span')
        question.className = styles.question
        question.setAttribute('role', 'status')
        const title = document.createElement('strong')
        title.textContent = thing.label
        question.append('Are you talking about the ' + thing.kind + ' ', title, '?')
        top.append(question, button('close', '×', press, 'Dismiss'))
        const actions = document.createElement('div')
        actions.className = styles.row
        const detail = document.createElement('span')
        detail.className = styles.item
        const at = thing.kind === 'thread' ? titles.get(thing.id) : undefined
        detail.textContent = at === undefined ? thing.id : 'Thread · ' + TextKit.age({ now, at, style: 'row' })
        detail.title = thing.id
        actions.append(button('yes', 'Yes', press), button('no', 'No', press))
        if (thing.kind === 'file') question.append(detail)
        else actions.append(detail)
        if (count > 1) {
          const controls = document.createElement('span')
          controls.className = styles.controls
          controls.append(button('back', '‹', press, 'Previous'), `${choice + 1} of ${count}`, button('next', '›', press, 'Next'))
          actions.append(controls)
        }
        drawer.append(top, actions)
        host.replaceChildren(drawer)
      }
      const used = yield* Deferred.make<void>()
      const paths = Promise.withResolvers<ReadonlyArray<string>>()
      const start = () => {
        if (index) return
        index = new DraftNameIndex({
          mode: manual ? 'press' : 'auto',
          threads: recent,
          files: async function* () {
            yield* await paths.promise
          },
        })
        if (manual) index.press()
        else index.use()
        Deferred.doneUnsafe(used, Effect.void)
      }
      // Bind the checkout read to the mount. Thread matches work even while the file list is in flight.
      yield* Effect.gen(function* () {
        yield* Deferred.await(used)
        paths.resolve(yield* catalogue(thread, host.dataset.project ?? '', host.dataset.host ?? ''))
        if (index) {
          const loaded = index.filled
          yield* Effect.promise(() => loaded)
          render()
        }
      }).pipe(Effect.forkScoped)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          controller.abort()
          paths.resolve([])
          index?.setMode('off')
          clear()
        }),
      )
      field.addEventListener(
        'keydown',
        event => {
          if (event.key !== 'Escape' || event.isComposing || !active) return
          event.preventDefault()
          event.stopImmediatePropagation()
          answer(active)
          clear()
          // Pressed for, then refused: the button comes back, and only the next press asks.
          if (manual) {
            requested = false
            render()
          }
        },
        { capture: true, signal },
      )
      yield* ThreadGuesses.recent.changes.pipe(
        Stream.runForEach(() =>
          Effect.sync(() => {
            index?.refreshThreads()
            render()
          }),
        ),
        Effect.forkScoped,
      )
      field.addEventListener(
        'input',
        () => {
          if (manual) requested = false
          render()
        },
        { signal },
      )
      // A send or a recalled draft can replace the editor's contents without an input event.
      const changes = new MutationObserver(render)
      changes.observe(field, { childList: true, subtree: true, characterData: true })
      yield* Effect.addFinalizer(() => Effect.sync(() => changes.disconnect()))
      if (!manual) start()
      render()
    }),
  )
