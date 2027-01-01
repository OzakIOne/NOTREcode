/**
 * The page side of `notre.state` and `notre.compose`, as the text of one script. A stored page gets it inline in its
 * frame document (`@notrecode/web-plugin/sandboxed-page`); a plugin frame loads the same text from the host at
 * `frameStatePath`, because its policy runs only scripts served from the host. One text, so the two never drift.
 *
 * The protocol, for a frame that writes its own: it posts `{ type: 'notre.state-on' }` once, gets
 * `{ type: 'notre.state-values', post, seen, values }` each time the values change, and sets one key with
 * `{ type: 'notre.state-set', n, key, value, pressed, at }`: `n` counts its own sets, `at` is the last `post` it read and
 * `pressed` says a person pressed something just before. It may also post `{ type: 'notre.state-labels', labels }` once,
 * naming in the words a person reads each key it keeps (`notre.state.labels`): a notice says "Towels off", not "towels off".
 *
 * Where the person is in the page: `notre.place({ item, offset })` posts `{ type: 'notre.place', item, offset }`, `item` the
 * `data-anchor` of the part on screen and `offset` how far down it (0 to 1). The app may send `{ type: 'notre.state-place',
 * item, offset }` back, and the frame scrolls there. Its own scroll, a key or a press posts `{ type: 'notre.page-acted' }`;
 * the echo of a scroll the app made is not one.
 */

/** Where the host serves the script to a plugin frame: `<script src="/ui/frame/notre/state.js"></script>`. */
export const frameStatePath = '/ui/frame/notre/state.js'

export const pageStateScript = `(() => {
  const listeners = []
  const localSets = new Map()
  let values = null
  let asked = false
  let n = 0
  let post = 0
  let scheduled = false
  let pressToken = 0
  let recentPress = false

  const put = (target, key, value) => {
    Object.defineProperty(target, key, { value: value, writable: true, enumerable: true, configurable: true })
  }
  const isArray = value => Object.prototype.toString.call(value) === '[object Array]'
  const sameJson = (left, right) => {
    if (left === right) return true
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false
    const leftArray = isArray(left)
    const rightArray = isArray(right)
    if (leftArray !== rightArray) return false
    if (leftArray) {
      if (left.length !== right.length) return false
      for (let index = 0; index < left.length; index++) if (!sameJson(left[index], right[index])) return false
      return true
    }
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    if (leftKeys.length !== rightKeys.length) return false
    for (let index = 0; index < leftKeys.length; index++) {
      const key = leftKeys[index]
      if (!Object.prototype.hasOwnProperty.call(right, key)) return false
      if (!sameJson(left[key], right[key])) return false
    }
    return true
  }
  const deliver = listener => {
    try {
      listener(JSON.parse(JSON.stringify(values)))
    } catch (error) {
      setTimeout(() => { throw error }, 0)
    }
  }
  const notify = () => {
    if (values === null) return
    const current = listeners.slice()
    for (let index = 0; index < current.length; index++) deliver(current[index])
  }
  const notifySoon = () => {
    if (scheduled) return
    scheduled = true
    setTimeout(() => {
      scheduled = false
      notify()
    }, 0)
  }
  const updatePress = () => {
    recentPress = true
    pressToken += 1
    const token = pressToken
    setTimeout(() => {
      if (token === pressToken) recentPress = false
    }, 5000)
  }
  addEventListener('pointerdown', updatePress)
  addEventListener('keydown', updatePress)

  // The person acted inside the page by themselves: the app stops following on it. Posted on each act, the app decides.
  const acted = () => {
    parent.postMessage({ type: 'notre.page-acted' }, '*')
  }
  // The scroll the app made last, read back as the browser holds it: its own echo is not the person acting.
  let echo = null
  const scrolled = event => {
    const target = event && event.target
    const scroller = target === undefined || target === null || target === document ? document.scrollingElement : target
    if (scroller === null || scroller === undefined) return
    if (echo !== null && echo.element === scroller && echo.left === scroller.scrollLeft && echo.top === scroller.scrollTop) return
    echo = null
    acted()
  }
  addEventListener('scroll', scrolled, true)
  addEventListener('keydown', acted)
  addEventListener('pointerdown', acted)

  // Scrolls the frame to the place the followed person is at: the part with data-anchor "item" sits a third of the way
  // down the frame at "offset" into it, or without an item the whole page is "offset" of the way down. An item this copy
  // of the page does not have scrolls nowhere.
  const scrollToPlace = data => {
    const scroller = document.scrollingElement
    if (scroller === null || scroller === undefined) return
    const viewport = globalThis.innerHeight
    const longest = Math.max(0, scroller.scrollHeight - viewport)
    let top = longest * data.offset
    if (data.item !== undefined) {
      const part = [...document.querySelectorAll('[data-anchor]')].find(element => element.getAttribute('data-anchor') === data.item)
      if (part === undefined) return
      const box = part.getBoundingClientRect()
      top = globalThis.scrollY + box.top + box.height * data.offset - viewport / 3
    }
    const y = Math.min(longest, Math.max(0, top))
    globalThis.scrollTo({ left: scroller.scrollLeft, top: y, behavior: 'instant' })
    echo = { element: scroller, left: scroller.scrollLeft, top: scroller.scrollTop }
  }
  const followPlace = data => {
    if (typeof data.offset !== 'number' || !(data.offset >= 0 && data.offset <= 1)) return
    if (data.item !== undefined && (typeof data.item !== 'string' || data.item.length < 1 || data.item.length > 200)) return
    scrollToPlace(data)
  }
  const place = options => {
    try {
      if (options === null || typeof options !== 'object') {
        console.error('notre.place: call it with { item, offset }')
        return
      }
      const item = options.item
      const offset = options.offset
      if (item !== undefined && (typeof item !== 'string' || item.length < 1 || item.length > 200)) {
        console.error('notre.place: item must be a string of 1 to 200 characters')
        return
      }
      if (typeof offset !== 'number' || !(offset >= 0 && offset <= 1)) {
        console.error('notre.place: offset must be a number from 0 to 1')
        return
      }
      parent.postMessage(item === undefined ? { type: 'notre.place', offset: offset } : { type: 'notre.place', item: item, offset: offset }, '*')
    } catch (error) {
      console.error('notre.place failed', error)
    }
  }

  const on = listener => {
    if (typeof listener !== 'function') return
    listeners.push(listener)
    if (!asked) {
      asked = true
      parent.postMessage({ type: 'notre.state-on' }, '*')
    }
    if (values !== null) setTimeout(() => deliver(listener), 0)
  }

  const set = (key, value) => {
    try {
      if (values === null) {
        console.warn('notre.state.set: values have not arrived yet')
        return
      }
      if (typeof key !== 'string' || key.length < 1 || key.length > 200) {
        console.error('notre.state.set: key must be a string of 1 to 200 characters')
        return
      }
      let text
      try {
        text = JSON.stringify(value)
      } catch (error) {
        console.error('notre.state.set: value cannot be written as JSON')
        return
      }
      if (typeof text !== 'string') {
        console.error('notre.state.set: value cannot be written as JSON')
        return
      }
      const parsed = JSON.parse(text)
      if (Object.prototype.hasOwnProperty.call(values, key) && sameJson(values[key], parsed)) return
      put(values, key, parsed)
      n += 1
      localSets.set(n, { key: key, value: parsed })
      const activation = typeof navigator !== 'undefined' && navigator ? navigator.userActivation : undefined
      const pressed = activation && typeof activation.isActive === 'boolean' ? activation.isActive === true : recentPress
      parent.postMessage({ type: 'notre.state-set', n: n, key: key, value: parsed, pressed: pressed, at: post }, '*')
      notifySoon()
    } catch (error) {
      console.error('notre.state.set failed', error)
    }
  }

  addEventListener('message', event => {
    if (!event || event.source !== parent) return
    const data = event.data
    if (data && data.type === 'notre.state-place') return followPlace(data)
    if (!data || data.type !== 'notre.state-values') return
    if (typeof data.post !== 'number' || data.post < 1 || typeof data.seen !== 'number' || !data.values || typeof data.values !== 'object') return
    post = data.post
    const next = JSON.parse(JSON.stringify(data.values))
    const seen = data.seen
    localSets.forEach((entry, setN) => {
      if (setN <= seen) localSets.delete(setN)
    })
    localSets.forEach(entry => {
      put(next, entry.key, entry.value)
    })
    const first = values === null
    const changed = first || !sameJson(values, next)
    values = next
    if (changed) notify()
  })

  const compose = text => {
    try {
      if (typeof text !== 'string' || text.trim() === '' || text.length > 4000) {
        console.error('notre.compose: text must be a string of 1 to 4000 characters')
        return
      }
      const activation = typeof navigator !== 'undefined' && navigator ? navigator.userActivation : undefined
      const pressed = activation && typeof activation.isActive === 'boolean' ? activation.isActive === true : recentPress
      if (!pressed) {
        console.warn('notre.compose: call it right after a press in the page')
        return
      }
      parent.postMessage({ type: 'notre.compose', text: text }, '*')
    } catch (error) {
      console.error('notre.compose failed', error)
    }
  }

  const labels = map => {
    try {
      if (map === null || typeof map !== 'object' || isArray(map)) {
        console.error('notre.state.labels: pass an object of key: label')
        return
      }
      const copy = {}
      for (const key of Object.keys(map)) {
        if (typeof map[key] !== 'string') {
          console.error('notre.state.labels: every label is a string')
          return
        }
        put(copy, key, map[key])
      }
      parent.postMessage({ type: 'notre.state-labels', labels: copy }, '*')
    } catch (error) {
      console.error('notre.state.labels failed', error)
    }
  }

  const frozen = Object.freeze({
    on: Object.freeze(on),
    set: Object.freeze(set),
    labels: Object.freeze(labels),
  })
  const notre = Object.freeze({ state: frozen, compose: Object.freeze(compose), place: Object.freeze(place) })
  Object.defineProperty(globalThis, 'notre', { value: notre, writable: false, configurable: false, enumerable: true })
})()`
