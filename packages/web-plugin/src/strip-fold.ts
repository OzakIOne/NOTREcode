import { Effect, Queue, Schema, Stream } from 'effect'
import { deviceStore } from './device-store.ts'

/** The strips above the composer a person opens and closes. */
export type FoldedStrip = 'subagents' | 'working' | 'goal' | 'automations' | 'queue' | 'workstream'

/** How a strip starts before anyone pressed it: one constant each, never read from what the strip shows. */
const startsOpen = { subagents: false, working: false, goal: false, automations: false, queue: false, workstream: false } as const satisfies Record<
  FoldedStrip,
  boolean
>

const isFoldedStrip = (strip: string): strip is FoldedStrip => Object.hasOwn(startsOpen, strip)

/**
 * The states this browser keeps across a reload, the oldest dropped first: a thread's own apart from its turns', so a
 * thread of many turns never drops what the person chose in another.
 */
const keptPresses = { threads: 400, turns: 400 } as const
const pressed = deviceStore('notrecode.strip-folds', Schema.Record(Schema.String, Schema.Boolean), {})

/** The places this page remembers drawing. */
const keptDrawn = 500
const drawn = new Map<string, boolean>()

/** The rows a person opened inside a strip, by the same places: for the page's life, as what the page drew. */
const opened = new Map<string, ReadonlyArray<string>>()
/** The mounted strips listening for a press on their band in the jump row. */
const askers = new Map<FoldedStrip, Set<(place: StripPlace) => void>>()

/** Where a strip sits: the panel (tab) that draws it, its thread, and its turn for a list each turn draws its own copy of. */
export interface StripPlace {
  readonly panel: string
  readonly thread: string
  readonly turn?: string
}

const keyOf = (strip: FoldedStrip, place: StripPlace) => [strip, place.panel, place.thread, place.turn ?? ''].join('\u0000')

/**
 * One group inside a list a person folds (the Workstream line's stages, the Subagents list's states): kept like the
 * strip's own fold, by the places it sits in and the group's own key, so a thread's other tab and a new turn's list
 * find the same answer. A row that joins a group never changes it.
 */
const keptGroupPresses = 2_000
const foldedGroups = deviceStore('notrecode.group-folds', Schema.Record(Schema.String, Schema.Boolean), {})
const groupKeyOf = (strip: FoldedStrip, place: StripPlace, group: string) => [...keyOf(strip, place).split('\u0000'), group].join('\u0000')

/** Stores `states` as the newest group presses this browser keeps. */
const storeGroups = (states: ReadonlyMap<string, boolean>) => {
  const all = [...Object.entries(foldedGroups.read()).filter(([key]) => !states.has(key)), ...states]
  foldedGroups.write(Object.fromEntries(all.slice(-keptGroupPresses)))
}

/** The place in whichever tab: a thread closed and opened again sits in a new tab, which finds the last press here. */
const inAnyTab = (place: StripPlace): StripPlace => ({ ...place, panel: '' })

/** A drawn key without its tab, so the tabs on one thread find each other. */
const anyTabOf = (key: string) => {
  const [strip, , ...rest] = key.split('\u0000')
  return [strip, '', ...rest].join('\u0000')
}

const isTurn = (key: string) => !key.endsWith('\u0000')

/** Stores `states` as the newest ones this browser keeps. */
const store = (states: ReadonlyMap<string, boolean>) => {
  const all = [...Object.entries(pressed.read()).filter(([key]) => !states.has(key)), ...states]
  const threads = all.filter(([key]) => !isTurn(key)).slice(-keptPresses.threads)
  const turns = all.filter(([key]) => isTurn(key)).slice(-keptPresses.turns)
  pressed.write(Object.fromEntries([...threads, ...turns]))
}

const keep = <Value>(kept: Map<string, Value>, key: string, value: Value) => {
  kept.delete(key)
  kept.set(key, value)
  const oldest = kept.keys().next()
  if (kept.size > keptDrawn && oldest.done !== true) kept.delete(oldest.value)
}

/**
 * Whether a strip above the composer is open (owner 2026-12-24: "it should just be closed if i closed it and opened if i
 * opened it"): it starts as its constant says and only a person's press changes it, whatever it lists. A strip is an
 * island the page mounts again at each turn, tab switch and reload, so its state is kept here and not in its model.
 * Two tabs on one thread fold apart (AGENTS.md, Writing plugins 7); a tab that never drew the strip starts from the
 * thread's last press. `places` are the names one strip goes by, the widest first; the first one known answers.
 */
export class StripFold {
  /** Whether the strip mounts open. This tab keeps that answer, and a new turn's list that takes it over stores it as its own. */
  static readonly mount = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>): boolean => {
    const stored = pressed.read()
    const own = places.map(place => keyOf(strip, place))
    const all = [...own, ...places.map(place => keyOf(strip, inAnyTab(place)))]
    const open = all.map(key => drawn.get(key) ?? stored[key]).find(state => state !== undefined) ?? startsOpen[strip]
    for (const key of own) keep(drawn, key, open)
    const missing = all.some(key => stored[key] === undefined)
    if (missing && all.some(key => stored[key] !== undefined)) store(new Map(all.map(key => [key, stored[key] ?? open])))
    return open
  }

  /** The person opened or closed the strip. The thread's other tabs on this page store what they show, so a reload leaves them alone. */
  static readonly press = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>, open: boolean): void => {
    const keys = [...places, ...places.map(inAnyTab)].map(place => keyOf(strip, place))
    const stored = pressed.read()
    const others = [...drawn].filter(([key]) => !keys.includes(key) && keys.includes(anyTabOf(key)) && stored[key] === undefined)
    for (const key of keys) keep(drawn, key, open)
    store(new Map([...others, ...keys.map(key => [key, open] as const)]))
  }

  /** The rows the person left open in the strip, for the next mount of it on this page. */
  static readonly openRows = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>): ReadonlyArray<string> => {
    for (const place of places) {
      const rows = opened.get(keyOf(strip, place))
      if (rows !== undefined) return rows
    }
    return []
  }

  /** The person opened or closed a row: `rows` are the ones open now, by a name that outlives the strip and its reads. */
  static readonly keepRows = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>, rows: ReadonlyArray<string>): void => {
    for (const place of places) keep(opened, keyOf(strip, place), rows)
  }

  /**
   * A press on a band in the thread's jump row asks its strip open: stored open for those places and told to every
   * mounted strip there. Only the person's own later press can fold it again.
   */
  static readonly ask = (strip: string, places: ReadonlyArray<StripPlace>): void => {
    if (!isFoldedStrip(strip)) return
    StripFold.press(strip, places, true)
    for (const place of places) for (const listener of askers.get(strip) ?? []) listener(place)
  }

  /** Each place a press asked this strip open, until the listener stops. */
  static readonly asked = (strip: string): Stream.Stream<StripPlace> =>
    Stream.callback<StripPlace>(queue =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (!isFoldedStrip(strip)) return () => {}
          const listener = (place: StripPlace) => Queue.offerUnsafe(queue, place)
          const set = askers.get(strip) ?? new Set<(place: StripPlace) => void>()
          set.add(listener)
          askers.set(strip, set)
          return () => {
            const now = askers.get(strip)
            if (now === undefined) return
            now.delete(listener)
            if (now.size === 0) askers.delete(strip)
          }
        }),
        release => Effect.sync(release),
      ),
    )

  /**
   * Whether one group starts open: the person's own press on this thread (or its tab), else the group's rule. A group
   * whose rows change never folds or unfolds itself.
   */
  static readonly mountGroup = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>, group: string, startsOpen: boolean): boolean => {
    const stored = foldedGroups.read()
    const own = places.map(place => groupKeyOf(strip, place, group))
    const all = [...own, ...places.map(place => groupKeyOf(strip, inAnyTab(place), group))]
    const open = all.map(key => drawn.get(key) ?? stored[key]).find(state => state !== undefined) ?? startsOpen
    for (const key of own) keep(drawn, key, open)
    return open
  }

  /** The person folded or unfolded one group. The thread's other tabs on this page store what they show. */
  static readonly pressGroup = (strip: FoldedStrip, places: ReadonlyArray<StripPlace>, group: string, open: boolean): void => {
    const keys = [...places, ...places.map(inAnyTab)].map(place => groupKeyOf(strip, place, group))
    const stored = foldedGroups.read()
    const others = [...drawn].filter(([key]) => !keys.includes(key) && keys.includes(anyTabOf(key)) && stored[key] === undefined)
    for (const key of keys) keep(drawn, key, open)
    storeGroups(new Map([...others, ...keys.map(key => [key, open] as const)]))
  }

  /** What a reload forgets: the page's memory, never the person's presses. */
  static readonly forgetPage = (): void => {
    drawn.clear()
    opened.clear()
  }
}
