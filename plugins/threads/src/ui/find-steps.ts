import { Command } from '@effect/ui'
import { Duration, Effect } from 'effect'
import { KernelClient } from '@notrecode/web-plugin/client'
import { explainError } from '@notrecode/web-plugin/errors'
import { scopedId } from '@notrecode/web-plugin/id-scope'
import { ScrollPlace } from '@notrecode/web-plugin/scroll-place'
import { MessageLines } from '@notrecode/threads/timeline'
import { messagesFind } from '../contracts.ts'
import { FindText } from '../find-text.ts'
import { FindInThread } from './find-in-thread.ts'
import type { FindKind, FindMatch } from './find-kinds.ts'
import { MessageWindow } from './message-window.ts'
import type { ReadingPlace } from './reload-scroll.ts'
import {
  ThreadViewMessage,
  ThreadViewPart,
  type FindPart,
  type FindSlice,
  type FindState,
  type ThreadViewModel,
  type ThreadViewServices,
  type ThreadViewStep,
} from './thread-view-part.ts'

/**
 * The find bar's code: its rules, the server's question and answer, the place the reader goes back to, and the update
 * cases of the bar. The thread view loads it with the bar (`LoadFind`, `thread-view-part.ts`), never on its first load.
 * The view part hands over the helpers it keeps in `ThreadViewPart.finding`.
 */
const { only, bounded, seekMessage, readPage, messagesOf, newestSeq, boxOf, RevealCall, FindMessages, RestoreFindPlace } = ThreadViewPart.finding

/** An update case's message, by its tag. */
type Msg<T extends ThreadViewMessage['_tag']> = Extract<ThreadViewMessage, { readonly _tag: T }>

/** One question the bar asks the server (`messages.find`): the thread, the bar's query and scopes, and a part's cursor. */
interface FindQuestion {
  readonly threadId: string
  readonly opened: number
  readonly query: string
  readonly kinds: ReadonlyArray<FindKind>
  readonly part: FindPart
  readonly before?: number
  readonly after?: number
}

/** The pause after the last key before the bar asks the server, so typing does not send a request per letter. */
const findAskPauseMillis = 100

/**
 * One part of the bar's question to the server, answered as `FoundMessages` or `FindMessagesFailed`. The messages' own text
 * and the tool calls are two questions, so tool calls go older only on a press with their own cursor. Typing waits a short
 * pause; a new key, scope, close or thread interrupts it (`Command.interrupt(FindMessages)`).
 */
const messages = (client: typeof KernelClient.Service, { threadId, opened, query, kinds, part, before, after }: FindQuestion) => {
  const asked = part === 'messages' ? kinds.filter(kind => kind !== 'tools') : ['tools' as const]
  const pause = before === undefined && after === undefined ? Effect.sleep(Duration.millis(findAskPauseMillis)) : Effect.void
  return pause.pipe(
    Effect.andThen(
      client.invoke(messagesFind, {
        thread: threadId,
        query,
        kinds: asked,
        ...(before === undefined ? {} : { before }),
        ...(after === undefined ? {} : { after }),
      }),
    ),
    Effect.map(answer =>
      ThreadViewMessage.FoundMessages({
        threadId,
        opened,
        query,
        kinds: [...kinds],
        part,
        ...(before === undefined ? {} : { before }),
        ...(after === undefined ? {} : { after }),
        found: [...answer.found],
        newest: answer.newest,
        searchedTo: answer.searchedTo,
        toolsHidden: answer.toolsHidden,
      }),
    ),
    Effect.catch(error =>
      Effect.succeed(
        ThreadViewMessage.FindMessagesFailed({
          threadId,
          opened,
          query,
          kinds: [...kinds],
          part,
          ...(before === undefined ? {} : { before }),
          ...(after === undefined ? {} : { after }),
          message: explainError(error).text,
        }),
      ),
    ),
  )
}

/**
 * Puts the reader back at the place they had when the find bar opened: the newest message (following again), the saved
 * offset in the pane, or the saved message and its offset once its row is drawn.
 */
const restorePlace = Effect.fn('find place restore')(function* ({ root, place }: { readonly root: string; readonly place: ReadingPlace | null }) {
  const box = boxOf(root)
  if (box === null) return ThreadViewMessage.FindRestored()
  ScrollPlace.sent(box)
  if (place === null) {
    MessageWindow.showNewest(box)
    return ThreadViewMessage.FindRestored()
  }
  if (place.messageId === null) {
    ScrollPlace.to(box, place.top)
    return ThreadViewMessage.FindRestored()
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const row = box.querySelector(`[data-message-id="${CSS.escape(place.messageId)}"]`)
    if (row !== null) {
      const offset = row.getBoundingClientRect().top - box.getBoundingClientRect().top
      ScrollPlace.by(box, offset - place.offset)
      return ThreadViewMessage.FindRestored()
    }
    yield* Effect.sleep(Duration.millis(50))
  }

  return ThreadViewMessage.FindRestored()
})

const hasCutText = (message: ThreadViewModel['messages'][number]) => message.parts.some(part => part._tag === 'Text' && (part.dropped ?? 0) > 0)

/** The page knows the new words unless it is behind the newest page or holds only a preview. Tool results have their own search. */
const needsNewerText = (model: ThreadViewModel, newest: number) => model.later !== null || model.messages.some(item => item.seq > newest && hasCutText(item))

/**
 * `expanded` with the long message a match sits in opened: folded, the marked word would be behind "Show all N lines". A
 * message the page holds cut counts as folded always, whatever words it has loaded: its row opens whole.
 */
const unfoldedFor = (model: ThreadViewModel, messageId: string): ThreadViewModel['expanded'] => {
  const message = model.messages.find(item => item.id === messageId)
  const key = MessageLines.key(messageId)
  if (message === undefined || model.expanded.includes(key)) return model.expanded
  // The pane alone knows how many lines a paragraph takes. Reveal a hit even before the pane measures it.
  if (!hasCutText(message)) {
    const text = FindText.ofMessage(message)
    if (text.split('\n').length <= MessageLines.fold && !(message.author.kind === 'human' && MessageLines.mayWrap(text))) return model.expanded
  }
  return [...model.expanded, key]
}

/** The scopes the segmented control shows after one press: All selects every kind (again, back to the default two), a kind toggles. */
const scopedKinds = (current: ReadonlyArray<FindKind>, kind: 'all' | FindKind): ReadonlyArray<FindKind> => {
  if (kind === 'all') return current.length === 3 ? [...FindInThread.defaultKinds] : ['user', 'agent', 'tools']
  if (current.includes(kind)) return current.filter(each => each !== kind)
  return [...current, kind]
}

/** One match's identity across a recomputed answer: an answer that lands must not move the bar off its match. */
const findKeyOf = (match: FindMatch): string => FindInThread.keyOf(match)

/** Whether an answer matches the bar's current question: its thread, open, query and scopes. */
const sameFindKinds = (left: ReadonlyArray<FindKind>, right: ReadonlyArray<FindKind>): boolean =>
  left.length === right.length && left.every(kind => right.includes(kind))

/** The message kinds asked of the server: the person's and the agent's text, never tool calls. */
const findMessageKinds = (kinds: ReadonlyArray<FindKind>): ReadonlyArray<FindKind> => kinds.filter(kind => kind !== 'tools')

/**
 * Whether older tool calls wait for a press: message texts go on by themselves, tool calls go further back only when the
 * reader presses (the bar's line and button, or Enter on the oldest match).
 */
const findToolsGoOnByPress = true

/** Whether the bar asks the server: a replay searches only the messages it holds. */
const serverFind = (model: ThreadViewModel): boolean => !model.replay

/** The matches the bar shows now, merged from the server's answers and the loaded messages' own. */
const displayedFind = (model: ThreadViewModel, find: FindState): Pick<FindState, 'matches' | 'truncated'> => {
  if (find.query.trim() === '') return { matches: [], truncated: false }
  const local = FindInThread.matches({ messages: messagesOf(model), query: find.query, kinds: find.kinds })
  if (!serverFind(model)) return { matches: [...local.matches], truncated: local.truncated }
  const answer = FindInThread.merge({
    local: local.matches,
    messages: find.messageSlice?.matches ?? [],
    tools: find.toolSlice?.matches ?? [],
    includeLocalTools: find.toolSlice === null,
  })
  return { matches: [...answer.matches], truncated: answer.truncated }
}

/**
 * The bar's matches over what this view holds now, with the current match kept when `anchor` names it (a page read
 * above the matches, a new message below) or, for a new query or toggle, the newest match at the reader's place.
 */
const locatedFind = (model: ThreadViewModel, find: FindState, anchor: FindMatch | undefined): FindState => {
  const answer = displayedFind(model, find)
  const index = FindInThread.keepIndex({ matches: answer.matches, anchor, readerSeq: newestSeq(model) })
  return { ...find, matches: answer.matches, truncated: answer.truncated, index }
}

/** One question to the server for `part`, as the bar asks it. */
const findAsk = (
  model: ThreadViewModel,
  find: FindState,
  part: FindPart,
  cursor?: { readonly before?: number; readonly after?: number },
): Command.Command<ThreadViewMessage, ThreadViewServices> =>
  FindMessages.make({
    threadId: model.threadId,
    opened: model.opened,
    query: find.query.trim(),
    kinds: [...find.kinds],
    part,
    ...(cursor?.before === undefined ? {} : { before: cursor.before }),
    ...(cursor?.after === undefined ? {} : { after: cursor.after }),
  })

/** Starts a new question for the bar's query and scopes: local matches at once, then the server's answers. */
const startFind = (model: ThreadViewModel, base: FindState, anchor: FindMatch | undefined, interrupt: boolean): ThreadViewStep => {
  const asks = serverFind(model) && base.query.trim() !== ''
  const wants = { messages: findMessageKinds(base.kinds).length > 0, tools: base.kinds.includes('tools') }
  const asking = { messages: asks && wants.messages, tools: asks && wants.tools }
  const find = locatedFind(
    model,
    {
      ...base,
      open: true,
      index: -1,
      matches: [],
      truncated: false,
      loading: asking.messages || asking.tools,
      messageSlice: null,
      toolSlice: null,
      toolsHidden: false,
      asking,
      error: '',
      retry: null,
      restoreAfter: null,
      toolStep: false,
    },
    anchor,
  )
  const commands: Array<Command.Command<ThreadViewMessage, ThreadViewServices>> = []
  if (interrupt && serverFind(model) && (model.find.asking.messages || model.find.asking.tools)) commands.push(Command.interrupt(FindMessages))
  if (asks && wants.messages) commands.push(findAsk(model, find, 'messages'))
  if (asks && wants.tools) commands.push(findAsk(model, find, 'tools'))
  const jumped = findJump(model, find)
  return { model: jumped.model, commands: [...commands, ...jumped.commands] }
}

/** Recomputes the bar's matches after a page joined or a message arrived, keeping the current match and never moving. */
const refreshFind = (step: ThreadViewStep, arrivals = false): ThreadViewStep => {
  const model = step.model
  if (!model.find.open) return step
  const anchor = model.find.matches[model.find.index]
  let find = locatedFind(model, model.find, anchor)
  const commands = [...step.commands]
  if (arrivals && serverFind(model) && find.query.trim() !== '') {
    const newest = Math.max(model.latest, newestSeq(model))
    const wants = { messages: findMessageKinds(find.kinds).length > 0, tools: find.kinds.includes('tools') }
    const askAfter = (part: FindPart, slice: FindSlice): void => {
      find = { ...find, asking: { ...find.asking, [part]: true }, loading: true, error: '', retry: null }
      commands.push(findAsk(model, find, part, { after: slice.newest }))
    }
    // A window that reaches the newest message counts its text from the loaded messages; one that stops before it asks. A
    // newer message the page holds cut has words the loaded text does not show, so it asks too.
    const slice = find.messageSlice
    if (wants.messages && slice !== null && !find.asking.messages && newest > slice.newest && needsNewerText(model, slice.newest)) askAfter('messages', slice)
    // A page's tool bodies are cut, so a new tool call is counted by the server, never from the page.
    if (wants.tools && find.toolSlice !== null && !find.asking.tools && newest > find.toolSlice.newest) askAfter('tools', find.toolSlice)
  }
  return { ...step, model: { ...model, find }, commands }
}

/** Puts the reader's saved place back once its row is loaded, after the bar closed. */
const restoreFindIfReady = (step: ThreadViewStep): ThreadViewStep => {
  const place = step.model.find.restoreAfter
  if (place === null || step.model.find.open) return step
  if (place.messageId !== null && !step.model.messages.some(item => item.id === place.messageId)) return step
  const find = { ...step.model.find, restoreAfter: null }
  return {
    ...step,
    model: { ...step.model, find },
    commands: [...step.commands, RestoreFindPlace.make({ root: scopedId('thread-scroll'), place })],
  }
}

/**
 * Whether the bar offers older tool calls: the bar is open on tool calls, more wait behind the slice, and the listed
 * matches hold room under the limit. One rule for the button the bar draws and the press that asks the server.
 */
const olderToolsOffered = (find: FindState): boolean =>
  find.open && find.kinds.includes('tools') && find.toolSlice !== null && find.toolSlice.searchedTo !== null && find.matches.length < FindInThread.max

/** Asks the next older slice of tool calls (never on its own: only a press goes further back there). */
const requestOlderTools = (model: ThreadViewModel): ThreadViewStep | undefined => {
  const find = model.find
  if (!olderToolsOffered(find) || !serverFind(model) || find.asking.tools) return undefined
  const slice = find.toolSlice
  if (slice === null || slice.searchedTo === null) return undefined
  const next = { ...find, asking: { ...find.asking, tools: true }, loading: true, error: '', retry: null, toolStep: true }
  return { model: { ...model, find: next }, commands: [findAsk(model, next, 'tools', { before: slice.searchedTo })] }
}

/**
 * Closes the bar: interrupts its requests and clears its matches. With a current match the reader stays where the match
 * is: the window stays around it, `later` stays offered and `following` is untouched. With no current match (nothing
 * found, or the field emptied), a bar that moved the reader puts them back at the saved place.
 */
const closeFind = (model: ThreadViewModel): ThreadViewStep => {
  if (!model.find.open) return only(model)
  const closed: FindState = {
    ...model.find,
    open: false,
    index: -1,
    matches: [],
    truncated: false,
    loading: false,
    messageSlice: null,
    toolSlice: null,
    toolsHidden: false,
    asking: { messages: false, tools: false },
    error: '',
    retry: null,
    moved: false,
    toolStep: false,
    restoreAfter: null,
    returnPlace: null,
  }
  const commands: Array<Command.Command<ThreadViewMessage, ThreadViewServices>> = [Command.interrupt(FindMessages)]
  if (model.find.matches[model.find.index] !== undefined) return { model: { ...model, find: closed }, commands }
  const place = model.find.returnPlace
  if (!model.find.moved) return { model: { ...model, find: closed }, commands }
  if (place === null) {
    const cleared = { ...model, find: closed, stoppedAt: null, seek: null, following: true, jumpedTo: '' }
    const back = readPage(cleared, 'newest')
    return {
      model: { ...back.model, find: closed },
      commands: [...commands, ...back.commands, RestoreFindPlace.make({ root: scopedId('thread-scroll'), place: null })],
    }
  }
  if (place.messageId === null || model.messages.some(item => item.id === place.messageId))
    return {
      model: { ...model, find: closed, trimmed: true },
      commands: [...commands, RestoreFindPlace.make({ root: scopedId('thread-scroll'), place })],
    }
  const seek = {
    messageId: place.messageId ?? '',
    root: scopedId('thread-scroll'),
    wash: false,
    restore: true,
    tries: 0,
  }
  const pending = { ...closed, restoreAfter: place }
  const step = seekMessage(only({ ...model, find: pending, seek }))
  return { model: step.model, commands: [...commands, ...step.commands] }
}

/** Moves the bar to its current match: a message is scrolled to, a tool call's row opened (loading around it first). */
const findJump = (model: ThreadViewModel, find: FindState): ThreadViewStep => {
  const match = find.matches[find.index]
  if (match === undefined) return only({ ...model, find, seek: null })
  const next: FindState = { ...find, jumps: find.jumps + 1, moved: true }
  if (match.callId !== '') {
    // The row may already be here with just the first line of its result. The same jump opens and fills either kind.
    if (serverFind(model))
      return seekMessage(
        only({
          ...model,
          find: next,
          seek: { messageId: match.messageId, root: scopedId('thread-scroll'), wash: false, tries: 0, callId: match.callId },
        }),
      )
    return {
      model: { ...model, find: next, expanded: model.expanded.includes(match.callId) ? model.expanded : [...model.expanded, match.callId] },
      commands: [RevealCall.make({ root: scopedId('thread-scroll'), callId: match.callId })],
    }
  }
  // Only scrolled to: the find marks paint the match itself, and a wash over the whole message hid it for 1.6 s
  // (owner 2026-12-11: "it highlights the whole source text, then after a while what's needed").
  return seekMessage(only({ ...model, find: next, seek: { messageId: match.messageId, root: scopedId('thread-scroll'), wash: false, tries: 0, find: true } }))
}

/** The update cases of the bar over the model they see: the code's answer to each Find message. */
const findCases = (model: ThreadViewModel) => ({
  FindOpened: (message: Msg<'FindOpened'>): ThreadViewStep => {
    // The shortcut over an open bar only takes the field again: the match and the place to go back to stay.
    const reopened = model.find.open
    if (reopened && message.query === undefined && message.kinds === undefined) return only({ ...model, find: { ...model.find, opens: model.find.opens + 1 } })
    // The place the reader stood at when the bar opened (`null`: at the newest message), to put them back on close.
    return startFind(
      model,
      {
        ...model.find,
        open: true,
        opens: model.find.opens + 1,
        query: message.query ?? model.find.query,
        kinds: message.kinds ?? model.find.kinds,
        returnPlace: reopened ? model.find.returnPlace : (message.place ?? null),
        moved: reopened && model.find.moved,
      },
      undefined,
      true,
    )
  },
  FindClosed: (): ThreadViewStep => bounded(closeFind(model)),
  FindTyped: (message: Msg<'FindTyped'>): ThreadViewStep => startFind(model, { ...model.find, open: true, query: message.value }, undefined, true),
  FindStepped: (message: Msg<'FindStepped'>): ThreadViewStep => {
    if (!model.find.open) return only(model)
    if (message.direction === 'older' && model.find.matches.length > 0 && model.find.index === 0) {
      const older = requestOlderTools(model)
      if (older !== undefined) return older
    }
    const index = FindInThread.step({ index: model.find.index, count: model.find.matches.length, direction: message.direction })
    return index < 0 ? only(model) : findJump(model, { ...model.find, index })
  },
  FindScoped: (message: Msg<'FindScoped'>): ThreadViewStep =>
    startFind(model, { ...model.find, open: true, kinds: scopedKinds(model.find.kinds, message.kind) }, undefined, true),
  FindMoreTools: (): ThreadViewStep => requestOlderTools(model) ?? only(model),
  FindRetried: (): ThreadViewStep => {
    if (!model.find.open || model.find.retry === null) return only(model)
    const retry = model.find.retry
    const next: FindState = {
      ...model.find,
      error: '',
      retry: null,
      loading: true,
      asking: { ...model.find.asking, [retry.part]: true },
    }
    return {
      model: { ...model, find: next },
      commands: [
        findAsk(model, next, retry.part, {
          ...(retry.before === undefined ? {} : { before: retry.before }),
          ...(retry.after === undefined ? {} : { after: retry.after }),
        }),
      ],
    }
  },
  FoundMessages: (message: Msg<'FoundMessages'>): ThreadViewStep => {
    if (!model.find.open || !serverFind(model)) return only(model)
    if (message.threadId !== model.threadId || message.opened !== model.opened) return only(model)
    if (message.query !== model.find.query.trim() || !sameFindKinds(message.kinds, model.find.kinds)) return only(model)
    const part = message.part
    const previous = part === 'messages' ? model.find.messageSlice : model.find.toolSlice
    // A side chat draws only what follows its thread's shared part: matches in that part are not its own.
    const fresh = [...FindInThread.expand(message.found.filter(hit => hit.seq > model.after))]
    const older = message.searchedTo !== null && message.searchedTo - 1 <= model.after ? null : message.searchedTo
    const mode = message.after !== undefined ? 'after' : message.before !== undefined ? 'before' : 'initial'
    const from = mode === 'after' ? message.after : mode === 'before' ? message.before : undefined
    const matches = [...FindInThread.combine({ existing: previous?.matches ?? [], fresh, mode, ...(from === undefined ? {} : { from }) })]
    const slice: FindSlice = {
      matches,
      searchedTo: mode === 'after' ? (previous?.searchedTo ?? null) : older,
      newest: Math.max(previous?.newest ?? 0, message.newest),
    }
    const stepped = part === 'tools' && model.find.toolStep && mode === 'before'
    const next: FindState = {
      ...model.find,
      messageSlice: part === 'messages' ? slice : model.find.messageSlice,
      toolSlice: part === 'tools' ? slice : model.find.toolSlice,
      toolsHidden: part === 'tools' ? message.toolsHidden : model.find.toolsHidden,
      asking: { ...model.find.asking, [part]: false },
      error: '',
      retry: null,
      toolStep: part === 'tools' ? false : model.find.toolStep,
    }
    const anchor = model.find.matches[model.find.index]
    let located = locatedFind(model, next, anchor)
    const commands: Array<Command.Command<ThreadViewMessage, ThreadViewServices>> = []
    const startAsk = (askPart: FindPart, cursor: { readonly before?: number; readonly after?: number }): void => {
      located = { ...located, asking: { ...located.asking, [askPart]: true }, loading: true, error: '', retry: null }
      commands.push(findAsk(model, located, askPart, cursor))
    }
    const wants = { messages: findMessageKinds(located.kinds).length > 0, tools: located.kinds.includes('tools') }
    // A seq the server does not know of yet is asked once: the message's own event asks again.
    const newestKnown = mode === 'after' && message.newest <= (previous?.newest ?? 0) ? 0 : Math.max(model.latest, newestSeq(model))
    const capped = located.matches.length >= FindInThread.max || located.truncated
    const wanted = part === 'messages' ? wants.messages : wants.tools
    const goesOn = wanted && mode !== 'after' && slice.searchedTo !== null && !capped && (part === 'messages' || !findToolsGoOnByPress)
    if (goesOn) {
      // The message texts go on by themselves; tool calls only go further back on a press.
      startAsk(part, { before: slice.searchedTo })
    } else if (
      part === 'messages' &&
      !located.asking.messages &&
      wants.messages &&
      located.messageSlice !== null &&
      located.messageSlice.searchedTo === null &&
      newestKnown > located.messageSlice.newest &&
      needsNewerText(model, located.messageSlice.newest)
    ) {
      startAsk('messages', { after: located.messageSlice.newest })
    }
    if (!located.asking.tools && wants.tools && located.toolSlice !== null && newestKnown > located.toolSlice.newest)
      startAsk('tools', { after: located.toolSlice.newest })
    let target: FindMatch | undefined
    if (stepped) {
      const known = new Set((previous?.matches ?? []).map(findKeyOf))
      const added = matches.filter(match => !known.has(findKeyOf(match)))
      const newest = added.at(-1)
      if (newest !== undefined) {
        const key = findKeyOf(newest)
        const at = located.matches.findIndex(match => findKeyOf(match) === key)
        // A target the limit cut off leaves the current match (`keepIndex`), never index -1.
        if (at !== -1) {
          target = newest
          located = { ...located, index: at }
        }
      }
    }
    located = { ...located, loading: located.asking.messages || located.asking.tools }
    const hadMatch = model.find.matches.length > 0 && model.find.index >= 0
    const jumpTo = target !== undefined || (!hadMatch && mode !== 'after' && located.matches.length > 0 && located.index >= 0)
    if (jumpTo) {
      const jumped = findJump({ ...model, find: located }, located)
      return { model: jumped.model, commands: [...commands, ...jumped.commands] }
    }
    return { model: { ...model, find: located }, commands }
  },
  FindMessagesFailed: (message: Msg<'FindMessagesFailed'>): ThreadViewStep => {
    if (!model.find.open || !serverFind(model)) return only(model)
    if (message.threadId !== model.threadId || message.opened !== model.opened) return only(model)
    if (message.query !== model.find.query.trim() || !sameFindKinds(message.kinds, model.find.kinds)) return only(model)
    const asking = { ...model.find.asking, [message.part]: false }
    const find: FindState = {
      ...model.find,
      asking,
      loading: asking.messages || asking.tools,
      error: message.message,
      retry: {
        part: message.part,
        ...(message.before === undefined ? {} : { before: message.before }),
        ...(message.after === undefined ? {} : { after: message.after }),
      },
      toolStep: message.part === 'tools' ? false : model.find.toolStep,
    }
    return only({ ...model, find })
  },
})

export const FindSteps = {
  cases: findCases,
  messages,
  restorePlace,
  refresh: refreshFind,
  restore: restoreFindIfReady,
  olderToolsOffered,
  unfoldedFor,
  startFind,
}
