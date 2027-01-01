import { generateNKeysBetween } from '@excalidraw/fractional-indexing'
import { Option, type Schema } from 'effect'

type Shape = Record<string, Schema.Json>

const allocate = Option.liftThrowable(generateNKeysBetween)

const orderOf = (a: Record<string, Schema.Json>, b: Record<string, Schema.Json>) => {
  const [first, second] = [String(a['index']), String(b['index'])]
  if (first !== second) return first < second ? -1 : 1
  return String(a['id']) < String(b['id']) ? -1 : 1
}

/** Project ties without changing stored versions. Keep each run below the next occupied place. */
export const drawingOrder = (shapes: ReadonlyArray<Shape>) => {
  const elements = shapes.toSorted(orderOf)
  const runs: Array<{ lower: string; upper: string; neighbours: Shape[] }> = []
  for (let start = 0; start < elements.length;) {
    const lower = String(elements[start]?.['index'])
    let end = start + 1
    while (end < elements.length && elements[end]?.['index'] === lower) end++
    if (end > start + 1) {
      const next = elements[end]?.['index']
      const allocated = allocate(lower, typeof next === 'string' ? next : null, end - start)
      // Imported scenes can contain arbitrary strings. Give the whole scene valid keys if a boundary is unreadable.
      if (Option.isNone(allocated)) {
        const fresh = generateNKeysBetween(null, null, elements.length)
        const rebuilt: Shape[] = elements.map((shape, i) => ({ ...shape, index: fresh[i] ?? lower }))
        return { elements: rebuilt, repairsFor: (edits: ReadonlyArray<Shape>) => (edits.some(edit => typeof edit['index'] === 'string') ? rebuilt : []) }
      }
      const places = allocated.value
      const neighbours = elements.slice(start, end).map((shape, i) => ({ ...shape, index: places[i] ?? lower }))
      for (const [i, shape] of neighbours.entries()) elements[start + i] = shape
      runs.push({ lower, upper: places.at(-1) ?? lower, neighbours })
    }
    start = end
  }

  // Splitting a run must also pin its other members or they would be redistributed on the next read.
  const repairsFor = (edits: ReadonlyArray<Shape>) =>
    runs.flatMap(({ lower, upper, neighbours }) =>
      edits.some(edit => {
        const place = edit['index']
        return typeof place === 'string' && lower < place && place <= upper
      })
        ? neighbours
        : [],
    )
  return { elements, repairsFor }
}
