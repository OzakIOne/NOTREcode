/**
 * The capture half of the scroll keeper (`scroll-keep.ts`): it reads the offsets before a swapped body leaves, so it runs
 * at once, while the restore half loads with the first swap (`body.ts`).
 */

/** One scrolled element, by its child-index path from the swapped view's container: a swapped body keeps the markup shape. */
export interface SavedScroll {
  readonly container: Element
  readonly path: ReadonlyArray<number>
  readonly top: number
  readonly left: number
  readonly element: Element
}

const scrollPathOf = (element: Element, root: Element): ReadonlyArray<number> | undefined => {
  const path: Array<number> = []
  let current: Element | null = element
  while (current !== null && current !== root) {
    const parent: Element | null = current.parentElement
    if (parent === null) return undefined
    path.unshift(Array.prototype.indexOf.call(parent.children, current))
    current = parent
  }
  return current === root ? path : undefined
}

const containersFor = (key: string): ReadonlyArray<Element> =>
  typeof document === 'undefined' ? [] : Array.from(document.querySelectorAll(`[data-wb-swap-key="${CSS.escape(key)}"]`))

/** The offsets inside the container of the view `key`, before its old body leaves: the new body starts at zero. */
export const captureScrolls = (key: string): ReadonlyArray<SavedScroll> => {
  const fresh: Array<SavedScroll> = []
  for (const container of containersFor(key)) {
    const save = (element: Element) => {
      if (element.scrollTop === 0 && element.scrollLeft === 0) return
      const path = scrollPathOf(element, container)
      if (path !== undefined) fresh.push({ container, path, top: element.scrollTop, left: element.scrollLeft, element })
    }
    save(container)
    for (const element of container.querySelectorAll('*')) save(element)
  }
  return fresh
}
