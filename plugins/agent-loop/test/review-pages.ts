import { invokeOperation } from '@notrecode/kernel-test/child'
import type { seeText, Viewport } from '@notrecode/web-plugin/testing'
import { Effect, Schema } from 'effect'

/** What the browser tests of a visual review share: the pictures they show and a thread that asks about them. */

export type Page = Parameters<typeof seeText>[0]

export const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
export const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

export const Created = Schema.Struct({ id: Schema.String })
export const Asked = Schema.Struct({ questionId: Schema.String })
const accounts = [
  ['Work laptop', 'macOS, this machine', 'Connected'],
  ['Home server', 'Linux, 192.168.1.20', 'Offline'],
  ['Phone', 'Paired in March', 'Connected'],
  ['Build machine', 'Linux, 24 cores', 'Connected'],
  ['Studio', 'macOS, shared with two people', 'Connected'],
] as const

/** The machines page as a screenshot of it reads: `gap` is one change, `since` another; `heading` and `from` make another page of it. */
export const machinesMock = (input: {
  readonly gap: number
  readonly since: boolean
  readonly wide: boolean
  readonly heading?: string
  readonly from?: number
}) =>
  `<body style="margin:0;background:#fff;color:#1c1c1f;font:15px/1.4 system-ui,sans-serif;display:flex">
${input.wide ? `<nav style="width:220px;padding:24px 16px;border-right:1px solid #e4e4e7;min-height:100vh;box-sizing:border-box;color:#52525b">${['Threads', 'Questions', 'Machines', 'Plugins', 'Settings'].map(name => `<p style="margin:0 0 14px${name === 'Machines' ? ';color:#1c1c1f;font-weight:600' : ''}">${name}</p>`).join('')}</nav>` : ''}
<main style="flex:1;padding:24px"><h1 style="margin:0 0 4px;font-size:20px">${input.heading ?? 'Machines'}</h1><p style="margin:0 0 16px;color:#666">Where your agents run.</p>
${accounts
  .slice(input.from ?? 0)
  .map(
    ([name, about, state]) =>
      `<div style="display:flex;justify-content:space-between;align-items:center;padding:${input.gap}px 0;border-top:1px solid #ddd"><span>${name}<br><small style="color:#666">${about}</small></span><span style="color:#666">${state === 'Offline' && input.since ? '<b style="color:#a13d00">Offline since 09:12</b>' : state}</span></div>`,
  )
  .join('')}</main></body>`

export const wide = { width: 1280, height: 800 }
export const tall = { width: 390, height: 844 }

export const pictureOf = (page: Page, html: string, size: { readonly width: number; readonly height: number }) =>
  Effect.promise(async () => {
    const browser = page.context().browser()
    if (browser === null) throw new Error('the session has no browser to draw the pictures with')
    const tab = await browser.newPage({ viewport: size })
    await tab.setContent(html)
    const bytes = await tab.screenshot()
    await tab.close()

    return bytes.toString('base64')
  })

/** The owner's own calls on the server behind `page`, and the pictures they store there. */
export const ownerOf = Effect.fn('review owner calls')(function* (page: Page) {
  const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
  const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
  if (server === null || token === null) return yield* Effect.die('the page carries no server address or token')
  const call = <S extends Schema.Codec<unknown, unknown>>(operation: string, input: Schema.Json, answer: S) =>
    Effect.flatMap(Effect.orDie(invokeOperation({ server, token, operation, input })), body => Schema.decodeUnknownEffect(Schema.fromJsonString(answer))(body))
  const stored = (name: string, mock: Omit<Parameters<typeof machinesMock>[0], 'wide'>, size: typeof wide = wide) =>
    Effect.flatMap(pictureOf(page, machinesMock({ ...mock, wide: size === wide }), size), base64 =>
      call('artifacts.put', { base64, name: `${name}.png` }, Created),
    )

  return { call, stored }
})
