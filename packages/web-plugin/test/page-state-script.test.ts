/* oxlint-disable antislop/no-unknown-parameters, antislop/no-unknown-returns, antislop/no-unsafe-dictionary-type -- the script under test takes whatever an agent's page hands it, and these tests hand it wrong values on purpose. */
import { assert, describe, it } from '@effect/vitest'
import { SandboxedPage } from '../src/sandboxed-page.ts'

interface ScriptStateApi {
  readonly on: (listener: (values: Record<string, unknown>) => void) => void
  readonly set: (key: unknown, value: unknown) => void
  readonly labels: (labels: unknown) => void
}

interface ScriptGlobal {
  notre?: { readonly state: ScriptStateApi; readonly compose: (text: unknown) => void; readonly place: (where: unknown) => void }
}

interface Timer {
  readonly ms: number
  readonly run: () => void
}

const fieldOf = (message: unknown, name: string): unknown => {
  if (typeof message !== 'object' || message === null || !(name in message)) return undefined
  const found = Object.entries(message).find(([key]) => key === name)
  return found?.[1]
}

/** The page's scrolling element and its parts with a `data-anchor`, as the frame's document reports them. */
interface FakeScroller {
  scrollTop: number
  scrollLeft: number
  readonly scrollHeight: number
}
interface FakePart {
  readonly anchor: string
  readonly top: number
  readonly height: number
}

const makePage = (options: { readonly userActivation?: boolean; readonly scroller?: FakeScroller; readonly parts?: ReadonlyArray<FakePart> } = {}) => {
  const scroller = options.scroller ?? { scrollTop: 0, scrollLeft: 0, scrollHeight: 0 }
  const parts = options.parts ?? []
  const document = {
    scrollingElement: options.scroller === undefined ? null : scroller,
    querySelectorAll: () =>
      parts.map(part => ({
        getAttribute: (name: string) => (name === 'data-anchor' ? part.anchor : null),
        getBoundingClientRect: () => ({ top: part.top, height: part.height }),
      })),
  }
  const posted: Array<unknown> = []
  const warnings: Array<ReadonlyArray<unknown>> = []
  const errors: Array<ReadonlyArray<unknown>> = []
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const timers: Array<Timer> = []
  let nextPost = 0
  const parent = { postMessage: (message: unknown) => posted.push(message) }
  const addEventListener = (name: string, listener: (event: unknown) => void) => {
    const current = listeners.get(name) ?? []
    current.push(listener)
    listeners.set(name, current)
  }
  const navigator = options.userActivation === undefined ? {} : { userActivation: { isActive: options.userActivation } }
  const setTimeout = (callback: () => void, ms = 0) => {
    timers.push({ ms, run: callback })
  }
  const console = {
    warn: (...args: ReadonlyArray<unknown>) => warnings.push(args),
    error: (...args: ReadonlyArray<unknown>) => errors.push(args),
  }
  const globalObject: ScriptGlobal & { scrollY?: number; innerHeight?: number; scrollTo?: (to: { top: number; left: number }) => void } = {
    innerHeight: 800,
    scrollY: 0,
    // The window scrolls the page's element, as a browser does for the document.
    scrollTo: to => {
      scroller.scrollTop = to.top
      scroller.scrollLeft = to.left
    },
  }
  // Runs the frame's own script string against hand-made globals, as a page would.
  // oxlint-disable-next-line typescript/no-new-func -- the script is a string to run in fake globals
  const execute = new Function('parent', 'addEventListener', 'navigator', 'setTimeout', 'console', 'globalThis', 'document', SandboxedPage.stateScript)
  execute(parent, addEventListener, navigator, setTimeout, console, globalObject, document)
  const dispatch = (name: string, event: unknown) => {
    for (const listener of listeners.get(name) ?? []) listener(event)
  }
  const runTimers = (ms: number) => {
    const due = timers.filter(timer => timer.ms === ms)
    for (const timer of due) {
      const index = timers.indexOf(timer)
      if (index >= 0) timers.splice(index, 1)
    }
    for (const timer of due) timer.run()
  }
  const flush = () => {
    let rounds = 0
    while (timers.some(timer => timer.ms === 0) && rounds < 100) {
      runTimers(0)
      rounds += 1
    }
  }
  const notre = () => {
    if (globalObject.notre === undefined) throw new Error('notre was not defined')
    return globalObject.notre
  }
  return {
    source: parent,
    posted,
    warnings,
    errors,
    timers,
    dispatch,
    runTimers,
    flush,
    globalObject,
    notre,
    values: (seen: number, values: Record<string, unknown>, source: unknown = parent, post = ++nextPost) => {
      dispatch('message', { data: { type: 'notre.state-values', post, seen, values }, source })
    },
  }
}

describe('the page state script', () => {
  it('defines a frozen notre.state on globalThis that cannot be replaced', () => {
    const page = makePage()
    const descriptor = Object.getOwnPropertyDescriptor(page.globalObject, 'notre')
    assert.isDefined(descriptor)
    assert.isFalse(descriptor?.writable)
    assert.isFalse(descriptor?.configurable)
    assert.isTrue(Object.isFrozen(page.notre()))
    assert.isTrue(Object.isFrozen(page.notre().state))
    assert.isTrue(Object.isFrozen(page.notre().state.on))
    assert.isTrue(Object.isFrozen(page.notre().state.set))
  })

  it('posts notre.compose only right after a press, and only a text of 1 to 4000 characters, telling the page nothing', () => {
    const unpressed = makePage({ userActivation: false })
    unpressed.notre().compose('Book the ferry')
    assert.deepStrictEqual(unpressed.posted, [])
    assert.strictEqual(unpressed.warnings.length, 1)

    const fallback = makePage()
    fallback.dispatch('pointerdown', {})
    fallback.notre().compose('Book the ferry')
    assert.deepStrictEqual(
      fallback.posted.filter(message => fieldOf(message, 'type') === 'notre.compose'),
      [{ type: 'notre.compose', text: 'Book the ferry' }],
    )

    const pressed = makePage({ userActivation: true })
    assert.isTrue(Object.isFrozen(pressed.notre().compose))
    for (const wrong of [42, '', '   ', 'x'.repeat(4001)]) pressed.notre().compose(wrong)
    assert.deepStrictEqual(pressed.posted, [])
    assert.strictEqual(pressed.errors.length, 4)
    pressed.notre().compose('fine')
    assert.deepStrictEqual(pressed.posted, [{ type: 'notre.compose', text: 'fine' }])
  })

  it('posts notre.state-labels with the words a person reads for each key, and nothing for a value that is not a map of strings', () => {
    const page = makePage()
    assert.isTrue(Object.isFrozen(page.notre().state.labels))
    page.notre().state.labels({ towels: 'Towels', torch: 'Torch' })
    assert.deepStrictEqual(page.posted, [{ type: 'notre.state-labels', labels: { towels: 'Towels', torch: 'Torch' } }])
    for (const wrong of [null, 'Towels', ['Towels'], { towels: 3 }]) page.notre().state.labels(wrong)
    assert.strictEqual(page.posted.length, 1)
    assert.strictEqual(page.errors.length, 4)
  })

  it('posts notre.state-on once on the first on and calls a listener late when values are known', () => {
    const page = makePage()
    const seen: Array<Record<string, unknown>> = []
    page.notre().state.on(values => seen.push(values))
    assert.deepStrictEqual(page.posted, [{ type: 'notre.state-on' }])
    assert.lengthOf(seen, 0)

    page.values(0, { a: 1 })
    assert.deepStrictEqual(seen, [{ a: 1 }])

    let second = 0
    page.notre().state.on(() => {
      second += 1
    })
    assert.deepStrictEqual(page.posted, [{ type: 'notre.state-on' }], 'only the first on posts')
    assert.strictEqual(second, 0, 'never called inside on')
    page.flush()
    assert.strictEqual(second, 1)
  })

  it('gives each listener its own copy and rethrows a throwing listener from a timer', () => {
    const page = makePage()
    const seen: Array<Record<string, unknown>> = []
    page.notre().state.on(() => {
      throw new Error('boom')
    })
    page.notre().state.on(values => {
      values['a'] = 99
      seen.push(values)
    })
    page.notre().state.on(values => {
      seen.push(values)
    })
    page.values(0, { a: 1 })
    assert.deepStrictEqual(seen, [{ a: 99 }, { a: 1 }])
    assert.throws(() => page.flush(), /boom/)
    assert.lengthOf(page.errors, 0)
  })

  it('refuses set before values, a bad key and an unwritable value without throwing', () => {
    const page = makePage()
    const api = page.notre().state
    assert.doesNotThrow(() => api.set('a', 1))
    assert.lengthOf(page.warnings, 1)
    assert.lengthOf(page.posted, 0)

    page.values(0, {})
    assert.doesNotThrow(() => api.set(1, 'x'))
    assert.doesNotThrow(() => api.set('', 'x'))
    assert.doesNotThrow(() => api.set('k'.repeat(201), 'x'))
    const circular: Record<string, unknown> = {}
    circular['self'] = circular
    assert.doesNotThrow(() => api.set('a', circular))
    assert.doesNotThrow(() => api.set('a', () => undefined))
    assert.lengthOf(page.errors, 5)
    assert.lengthOf(page.posted, 0)
  })

  it('does nothing when set writes the JSON the key already has', () => {
    const page = makePage()
    let calls = 0
    page.notre().state.on(() => {
      calls += 1
    })
    page.values(0, { a: 1 })
    calls = 0
    page.notre().state.set('a', 1)
    page.flush()
    assert.lengthOf(page.posted, 1, 'only the state-on message')
    assert.strictEqual(calls, 0)

    page.notre().state.set('a', 2)
    assert.deepStrictEqual(page.posted.slice(1), [{ type: 'notre.state-set', n: 1, key: 'a', value: 2, pressed: false, at: 1 }])
    page.flush()
    assert.strictEqual(calls, 1)
    page.notre().state.set('a', 2)
    page.flush()
    assert.lengthOf(page.posted, 2)
    assert.strictEqual(calls, 1)
  })

  it('changes the local value at once, numbers each set and calls listeners once for several sets', () => {
    const page = makePage()
    const seen: Array<Record<string, unknown>> = []
    page.notre().state.on(values => seen.push(values))
    page.values(0, {})
    seen.length = 0
    page.notre().state.set('a', 1)
    page.notre().state.set('b', 2)
    assert.lengthOf(seen, 0, 'called soon, not inside set')
    assert.deepStrictEqual(page.posted.slice(1), [
      { type: 'notre.state-set', n: 1, key: 'a', value: 1, pressed: false, at: 1 },
      { type: 'notre.state-set', n: 2, key: 'b', value: 2, pressed: false, at: 1 },
    ])
    page.flush()
    assert.deepStrictEqual(seen, [{ a: 1, b: 2 }])
    page.notre().state.set('a', 1)
    assert.lengthOf(page.posted, 3, 'the same local JSON posts nothing')
  })

  it('reports pressed from userActivation or from a recent pointerdown or keydown', () => {
    // A press also posts notre.page-acted, so each set is read as the newest notre.state-set.
    const lastSet = (page: { readonly posted: ReadonlyArray<unknown> }) => page.posted.filter(message => fieldOf(message, 'type') === 'notre.state-set').at(-1)

    const active = makePage({ userActivation: true })
    active.notre().state.on(() => undefined)
    active.values(0, {})
    active.notre().state.set('a', 1)
    assert.strictEqual(fieldOf(lastSet(active), 'pressed'), true)

    const inactive = makePage({ userActivation: false })
    inactive.notre().state.on(() => undefined)
    inactive.values(0, {})
    inactive.dispatch('pointerdown', {})
    inactive.notre().state.set('a', 1)
    assert.strictEqual(fieldOf(lastSet(inactive), 'pressed'), false)

    const fallback = makePage()
    fallback.notre().state.on(() => undefined)
    fallback.values(0, {})
    fallback.notre().state.set('a', 1)
    assert.strictEqual(fieldOf(lastSet(fallback), 'pressed'), false)
    fallback.dispatch('pointerdown', {})
    fallback.notre().state.set('a', 2)
    assert.strictEqual(fieldOf(lastSet(fallback), 'pressed'), true)
    fallback.flush()
    fallback.runTimers(5000)
    fallback.notre().state.set('a', 3)
    assert.strictEqual(fieldOf(lastSet(fallback), 'pressed'), false)
    fallback.dispatch('keydown', {})
    fallback.notre().state.set('a', 4)
    assert.strictEqual(fieldOf(lastSet(fallback), 'pressed'), true)
  })

  it('takes values only from parent, replays unseen local sets and forgets acknowledged ones', () => {
    const page = makePage()
    const seen: Array<Record<string, unknown>> = []
    page.notre().state.on(values => seen.push(values))
    page.values(0, {})
    assert.deepStrictEqual(seen, [{}], 'the first values message calls the listener')
    page.values(0, {})
    assert.lengthOf(seen, 1, 'an unchanged message does not call')

    page.values(99, { a: 7 }, {})
    assert.deepStrictEqual(seen, [{}], 'another source is ignored')

    page.notre().state.set('a', 2)
    page.notre().state.set('b', 3)
    page.flush()
    assert.deepStrictEqual(seen.at(-1), { a: 2, b: 3 })
    const before = seen.length

    page.values(1, { a: 9, c: 4 })
    assert.strictEqual(seen.length, before + 1)
    assert.deepStrictEqual(seen.at(-1), { a: 9, c: 4, b: 3 }, 'unseen local b stays, acknowledged local a goes')

    const settled = seen.length
    page.values(2, { a: 9, c: 4, b: 3 })
    assert.strictEqual(seen.length, settled, 'same values again after forgetting local b does not call')
  })

  it('sends the post of the values message it last applied with each set', () => {
    const page = makePage()
    page.notre().state.on(() => undefined)
    page.values(0, {})
    page.notre().state.set('a', 1)
    page.values(0, { x: 1 }, undefined, 5)
    page.notre().state.set('b', 2)
    assert.deepStrictEqual(page.posted.slice(1), [
      { type: 'notre.state-set', n: 1, key: 'a', value: 1, pressed: false, at: 1 },
      { type: 'notre.state-set', n: 2, key: 'b', value: 2, pressed: false, at: 5 },
    ])
  })
})

describe('where the person is in a page (notre.place)', () => {
  it('posts the item and how far down it, and refuses a place that is not a part of the page', () => {
    const page = makePage()
    page.notre().place({ item: 'pricing', offset: 0.4 })
    page.notre().place({ offset: 0 })
    assert.deepStrictEqual(page.posted, [
      { type: 'notre.place', item: 'pricing', offset: 0.4 },
      { type: 'notre.place', offset: 0 },
    ])
    for (const wrong of [{ offset: 1.5 }, { offset: Number.NaN }, { item: '', offset: 0.2 }, { item: 'x'.repeat(201), offset: 0.2 }, 'pricing', undefined]) {
      page.notre().place(wrong as never)
    }
    assert.lengthOf(page.errors, 6)
    assert.lengthOf(page.posted, 2, 'nothing wrong is posted')
  })

  it('scrolls the frame to the same part, a third of the way down, or to the same offset of the whole page', () => {
    const scroller = { scrollTop: 0, scrollLeft: 0, scrollHeight: 2000 }
    const page = makePage({ scroller, parts: [{ anchor: 'pricing', top: 600, height: 400 }] })
    page.dispatch('message', { data: { type: 'notre.state-place', item: 'pricing', offset: 0.5 }, source: page.source })
    // The part's top is at 600 in the viewport, its middle at 800; a third of the 800 px viewport is 266.67 px above it.
    assert.closeTo(scroller.scrollTop, 800 - 800 / 3, 0.01)

    page.dispatch('message', { data: { type: 'notre.state-place', offset: 0.5 }, source: page.source })
    assert.strictEqual(scroller.scrollTop, (2000 - 800) * 0.5, 'without an item, the whole page is that far down')

    page.dispatch('message', { data: { type: 'notre.state-place', item: 'missing', offset: 0.5 }, source: page.source })
    assert.strictEqual(scroller.scrollTop, 600, 'an item this copy of the page does not have scrolls nowhere')

    page.dispatch('message', { data: { type: 'notre.state-place', item: 'pricing', offset: 7 }, source: page.source })
    assert.strictEqual(scroller.scrollTop, 600, 'a bad offset scrolls nowhere')
  })

  it('tells the app when the person acts in the page, and not when the app itself scrolled it', () => {
    const scroller = { scrollTop: 0, scrollLeft: 0, scrollHeight: 2000 }
    const page = makePage({ scroller, parts: [{ anchor: 'pricing', top: 600, height: 400 }] })
    page.dispatch('message', { data: { type: 'notre.state-place', item: 'pricing', offset: 0.5 }, source: page.source })
    page.dispatch('scroll', { target: scroller })
    assert.deepStrictEqual(page.posted, [], 'the echo of the app’s scroll is not the person acting')

    scroller.scrollTop = 120
    page.dispatch('scroll', { target: scroller })
    assert.deepStrictEqual(page.posted, [{ type: 'notre.page-acted' }], 'their own scroll is')

    page.dispatch('keydown', {})
    page.dispatch('pointerdown', {})
    assert.deepStrictEqual(
      page.posted,
      [{ type: 'notre.page-acted' }, { type: 'notre.page-acted' }, { type: 'notre.page-acted' }],
      'a key and a press inside the page are the person acting too',
    )
  })
})
