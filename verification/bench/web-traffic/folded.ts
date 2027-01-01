import { callsOf } from '@notrecode/web-testing'
import type { Page } from '@playwright/test'
import { Option, Schema } from 'effect'

// Same mail format as plugins/threads/test/folded-thread.system.test.ts.
const turns = 240
const mailId = (turn: number) => 'a' + String(turn).padStart(7, '0')
const lines = (turn: number) => Array.from({ length: 40 }, (_, line) => `Finding ${turn}.${line}: this file reads its settings twice and can read them once.`)

export const foldedDocument = () => {
  const human = { id: 'local', kind: 'human', installation: null }
  const agent = { id: 'agent', kind: 'agent', installation: null }
  const createdAt = Date.UTC(2026, 11, 21)
  const id = 'folded-history'
  return {
    format: 'notrecode.threads.export',
    version: 1,
    exportedAt: createdAt + turns * 2000,
    thread: {
      id,
      title: 'Folded history',
      createdBy: human,
      createdAt,
      updatedAt: createdAt + turns * 2000,
      project: null,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    },
    messages: Array.from({ length: turns * 2 }, (_, index) => {
      const turn = Math.floor(index / 2) + 1
      const question = index % 2 === 0
      const key = mailId(turn)
      const text = question
        ? `Question ${turn}: what did the reviewer find?`
        : `Message ${key} from reviewer:\n\n${lines(turn).join('\n')}\n\nAnswer it with agents_send { "replyTo": "${key}" }.`
      return {
        id: 'folded-' + index,
        thread: id,
        seq: index + 1,
        parts: [{ _tag: 'Text', text }],
        author: question ? human : agent,
        onBehalfOf: null,
        correlationId: 'turn-' + turn,
        at: createdAt + index * 1000,
      }
    }),
  }
}

const readPage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      operation: Schema.Literal('messages.list'),
      input: Schema.Struct({ thread: Schema.String, order: Schema.Literal('desc'), cursor: Schema.Number, limit: Schema.Number }),
    }),
  ),
)

export const foldedWalk = async (page: Page, thread: string) => {
  const report = (turn: number) => page.locator(`#messages [data-mail="${mailId(turn)}"]`)
  await report(turns).waitFor()
  const first = report(1)
  if (await first.count()) throw new Error('Expected the oldest report outside the opening page')
  const pages: string[] = []
  const sent = (payload: string) => {
    for (const call of callsOf(payload)) {
      const parsed = readPage(call)
      if (Option.isNone(parsed) || parsed.value.input.thread !== thread) continue
      const { cursor, limit } = parsed.value.input
      pages.push(`${cursor}/${limit}`)
    }
  }
  return {
    scroll: async () => {
      // Listen through CDP in the collector, where the already open socket is visible.
      await page.waitForFunction(
        () => {
          const pane = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
          if (!pane) return false
          pane.scrollTop = -(pane.scrollHeight - pane.clientHeight)
          return document.querySelector('#messages [data-mail="a0000001"]') !== null
        },
        undefined,
        { polling: 'raf', timeout: 60000 },
      )
      await first.locator('[data-part="message-lines"]').waitFor()
      if ((await first.innerText()).includes('Finding 1.39:')) throw new Error('The oldest report was already expanded')
    },
    sent,
    pages,
    expand: async () => {
      await first.locator('[data-part="message-lines"]').click()
      await first.filter({ hasText: 'Finding 1.39:' }).waitFor()
      const text = await first.innerText()
      if (!lines(1).every(line => text.includes(line))) throw new Error('Incomplete report after expansion')
    },
  }
}
