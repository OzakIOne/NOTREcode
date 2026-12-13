import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { fill, pressKey } from './act.ts'
import { modKey } from './keys.ts'
import { pairedTools } from './paired.ts'
import { seeVisible } from './see.ts'

type Tools = Effect.Success<ReturnType<typeof pairedTools>>

/** Each page's pairing, made on its first command: a page pairs once and keeps the pairing for its life. */
const pairings = new WeakMap<Page, Tools>()

const toolsOf = Effect.fn('page tools pair')(function* (page: Page) {
  const known = pairings.get(page)
  if (known !== undefined) return known
  // A phone pairs from its Menu drawer, a wide screen from the rail foot: the page's own width says which.
  const size = page.viewportSize() ?? { width: 1280, height: 800 }
  const tools = yield* pairedTools(page, { name: 'paired', width: size.width, height: size.height })
  pairings.set(page, tools)

  return tools
})

/**
 * Runs one of the page's typed commands (golden rule 12) the way WebMCP and the TUI do: through the page's own pairing
 * and `page.call`, never through simulated input. The pairing is made through the page's caller (`pageCaller`) on the
 * first command and reused after; a refused command fails the step with the server's answer.
 */
export const runPageCommand = Effect.fn('page command run')(function* (options: {
  readonly page: Page
  readonly command: string
  readonly input?: Schema.Json
}) {
  const tools = yield* toolsOf(options.page)
  const result = yield* tools.call(options.command, options.input ?? {})
  if (result.isError) return yield* Effect.die(new Error(`${options.command} was refused: ${result.content.map(part => part.text).join('\n')}`))

  return result
})

/** Opens a panel of `kind` through the layout's own command, as `every-panel` does, not through the palette's text. */
export const openPanel = (options: { readonly page: Page; readonly kind: string; readonly params?: Schema.Json }) =>
  runPageCommand({
    page: options.page,
    command: 'page.layout.open',
    input: options.params === undefined ? { kind: options.kind } : { kind: options.kind, params: options.params },
  })

/**
 * Picks a palette row as a person does: `${modKey}+k`, the query typed, then the row whose `data-value` is `value`. For
 * the palette's own proofs; any other test runs the command (`runPageCommand`).
 */
export const paletteRow = Effect.fn('palette row pick')(function* (options: { readonly page: Page; readonly query: string; readonly value: string }) {
  yield* pressKey(options.page, `${modKey}+k`)
  yield* seeVisible(options.page, '#palette-input', 20_000)
  yield* fill(options.page, '#palette-input', options.query)
  const row = `#palette-list [data-value="${options.value}"]`
  yield* seeVisible(options.page, row, 20_000)
  yield* Effect.promise(() => options.page.locator(row).first().click())
})
