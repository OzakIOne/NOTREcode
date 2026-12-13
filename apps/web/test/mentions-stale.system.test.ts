import { assert, describe, it } from '@effect/vitest'
import { Mentions } from '@notrecode/runtime-contracts/mention-tokens'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { MentionCompletion } from '../src/web/views/mention-composer.ts'
import { composerValue, fill, openSession, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * VISION 4.14 under a slow lookup: a mention read that comes back after the person typed on answers a draft nobody holds.
 * The list the person already has stays on screen while the next lookup runs — marked busy, so it neither flickers shut
 * and open on every keystroke nor loses the row the keys were on — and only an answer for the draft in the field replaces
 * its rows. A tap takes the row it landed on, never the row a later list put at that position. The lookup is held on the
 * wire (the probe withholds its frame), so the composer sees the real answer of a real `fs.mentions` call, only later;
 * `g2-mentions-stale/` holds the captures.
 */

/** What the page's probe holds: the frames it withheld, and every list a paint put on screen, with the draft behind it. */
interface ProbeState {
  armed: boolean
  held: Array<{ socket: WebSocket; frame: string }>
  painted: Array<{ draft: string; kinds: Array<string>; busy: boolean }>
}

declare global {
  /** The probe the page keeps for one case, from the install to the assertion that reads what it saw. */
  var notrecodeMentionsProbe: ProbeState | undefined
}

/** One row of the list, as `MentionRows` shapes it: the kind, the label and what the inserted token points at. */
const mention = (kind: 'file' | 'thread' | 'agent', target: string) => ({
  key: `mention:${kind}:${target}`,
  kind,
  group: kind,
  icon: kind,
  label: target,
  handle: '',
  detail: kind,
  run: null,
  target,
  token: kind,
})

/**
 * The operations a mention lookup reads, whatever kind it asks for: files, threads and agents.
 */
const lookupOperations: ReadonlyArray<string> = ['fs.mentions', 'threads.list', 'agents.list']

/**
 * Installs the probe: `send` withholds a frame that carries a mention lookup while it is armed, and a mutation observer
 * records each list the page paints next to the draft the field held at that moment — the three facts the case is about.
 */
const installProbe = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(operations => {
      const state: ProbeState = { armed: false, held: [], painted: [] }
      globalThis.notrecodeMentionsProbe = state
      const send = WebSocket.prototype.send
      WebSocket.prototype.send = function (this: WebSocket, frame: Parameters<WebSocket['send']>[0]) {
        if (state.armed && typeof frame === 'string' && operations.some(operation => frame.includes(operation))) {
          state.held.push({ socket: this, frame })
          return undefined
        }
        return send.call(this, frame)
      }
      const record = () => {
        const menu = document.querySelector('#mentions')
        const field = document.querySelector('#message-draft')
        if (menu === null || field === null) return
        const value = 'value' in field ? String(field.value) : ''
        const kinds = [...menu.querySelectorAll<HTMLElement>('[data-mention]')].map(row => row.dataset.mention ?? '')
        const busy = menu.getAttribute('aria-busy') === 'true'
        const last = state.painted.at(-1)
        if (last !== undefined && last.draft === value && last.kinds.join() === kinds.join() && last.busy === busy) return
        state.painted.push({ draft: value, kinds, busy })
      }
      // The list marks its own staleness on the element it was painted into, so the attribute is what a repaint reports.
      new MutationObserver(record).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] })
    }, lookupOperations),
  )

/** Whether the probe withholds mention lookups from here on. */
const withhold = (page: Page, armed: boolean) =>
  Effect.promise(() =>
    page.evaluate(value => {
      const state = globalThis.notrecodeMentionsProbe
      if (state !== undefined) state.armed = value
    }, armed),
  )

/** Sends up to `count` withheld frames, oldest first, and stops withholding: the answers these drafts asked for arrive. */
const release = (page: Page, count: number) =>
  Effect.promise(() =>
    page.evaluate(limit => {
      const state = globalThis.notrecodeMentionsProbe
      if (state === undefined) return 0
      state.armed = false
      const send = WebSocket.prototype.send
      for (const held of state.held.splice(0, limit)) send.call(held.socket, held.frame)
      return state.held.length
    }, count),
  )

/** Every list the page painted, in order, with the draft the field held at that paint. */
const painted = (page: Page) => Effect.promise(() => page.evaluate(() => globalThis.notrecodeMentionsProbe?.painted ?? []))

/** The list's own busy flag, or `null` while no list is on the page: `'true'` while its rows answer an earlier draft. */
const busy = (page: Page) => Effect.promise(() => page.evaluate(selector => document.querySelector(selector)?.getAttribute('aria-busy') ?? null, '#mentions'))

const field = '#message-draft'
const menu = '#mentions'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const answer = { text: ['Noted: the token reached the turn.'] }
// Two scripted answers per viewport: the message that opens the thread, then the message that mentions.
const script = JSON.stringify(viewports.flatMap(() => [answer, answer]))

/** The first element a selector names, visible: the menu lists several rows of one kind. */
const seeFirst = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'visible', timeout: 0 }))

/**
 * The list, once the read behind it answered: the busy flag an edit raised is gone and the rows answer the draft in the
 * field. Waited on that flag, not on a row kind — the rows an edit retired already held a row of every kind the mention
 * offered, so a visible agent row says nothing about which draft answered it.
 */
const seeSettled = (page: Page) =>
  Effect.promise(() => page.waitForFunction(() => document.querySelector('#mentions')?.getAttribute('aria-busy') === 'false', undefined, { timeout: 0 }))

/** The middle of the first row a selector names: where a finger or a pointer lands on the list. */
const rowCentre = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).first().boundingBox()
    if (box === null) throw new Error(`${selector} has no box to land on`)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  })

/** The composer's value, once it holds the token the person picked. */
const waitForValue = (page: Page, pattern: string) =>
  Effect.promise(() =>
    page.waitForFunction(
      ([selector, matched]) => new RegExp(matched).test(document.querySelector<HTMLTextAreaElement>(selector)?.value ?? ''),
      [field, pattern] as const,
      { timeout: 0 },
    ),
  )

describe('web: a delayed mention lookup', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a lookup released after the draft moved on never paints its rows against it, and an old tap inserts nothing',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          // The session runs as this repository, so the thread's workspace is a real one and `@` has files to offer.
          const project = path.resolve(import.meta.dirname, '..', '..')
          const { paths, open, pageErrors } = yield* openSession(script, { devArgs: ['--project', project] })
          yield* fs.makeDirectory(path.join(paths.artifacts, 'g2-mentions-stale'), { recursive: true })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `g2-mentions-stale/${viewport.name}-${name}.png`)

            // The composer belongs to a thread once the first message made one: `@` then reads that thread's workspace.
            yield* seeAttached(page, field)
            yield* fill(page, field, `Mentions on the ${viewport.name}`)
            yield* press(page, field, 'Enter')
            yield* seeText(page, '#messages', 'Noted: the token reached the turn.')
            yield* installProbe(page)

            // The list the person sees before the race: a bare `@` offers the workspace's files first, and the row they
            // are about to tap is the first of them.
            yield* fill(page, field, 'read ')
            yield* press(page, field, '@')
            yield* seeFirst(page, `${menu} [data-mention="file"]`)
            yield* shoot('01-open')
            const row = yield* rowCentre(page, `${menu} [role="option"]`)

            // The bare mention's lookup is now the network's, not the page's.
            yield* withhold(page, true)
            // The person narrows the mention while that lookup is still out: every keystroke asks again, and each answer
            // belongs to a draft the next keystroke has already replaced.
            yield* Effect.promise(() => page.locator(field).type('agent:', { delay: 20 }))
            // The rows on screen answered the draft before this edit: the list keeps them while the next lookup runs,
            // marked busy, so it neither flickers shut and open on a keystroke nor loses the row the keys were on.
            assert.strictEqual(yield* busy(page), 'true', `an edit keeps the list it painted, marked busy (${viewport.name})`)
            assert.isTrue(
              (yield* Effect.promise(() => page.locator(`${menu} [role="option"]`).count())) > 0,
              `the busy list still holds the rows it painted (${viewport.name})`,
            )
            yield* shoot('02-held')
            // …and taps where the first row was, on rows the edit has retired: the tap inserts nothing.
            if (viewport.touch === true) yield* Effect.promise(() => page.touchscreen.tap(row.x, row.y))
            else yield* Effect.promise(() => page.mouse.click(row.x, row.y))

            // The held answers land, oldest first: the bare mention's, then the kind's.
            yield* release(page, 64)
            // The list the person may see answers `read @agent:` and nothing else.
            yield* seeSettled(page)
            yield* seeFirst(page, `${menu} [data-mention="agent"]`)
            assert.strictEqual(yield* busy(page), 'false', `an answer clears the busy list (${viewport.name})`)
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(`${menu} [role="option"]:not([data-mention="agent"])`).count()),
              0,
              `the list the person sees answers the draft in the field (${viewport.name})`,
            )
            assert.strictEqual(
              yield* Effect.promise(() => composerValue(page.locator(field))),
              'read @agent:',
              `nothing an old tap carried reached the draft (${viewport.name})`,
            )
            yield* shoot('03-current')

            // A key on the list the person sees takes a row of it: the token, never a send.
            yield* press(page, field, 'Enter')
            yield* waitForValue(page, '^read @agent:[-\\w.:]+ $')
            yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 0 }))
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('#messages [data-mention-chip]').count()),
              0,
              `the pick posts nothing (${viewport.name})`,
            )
            assert.isTrue(
              yield* Effect.promise(() => page.evaluate(selector => document.activeElement === document.querySelector(selector), field)),
              `the pick leaves the caret in the field (${viewport.name})`,
            )
            yield* shoot('04-picked')

            // Every list the page painted while it was not busy answers the draft that was in the field when it painted:
            // a lookup that arrives late is dropped, not drawn over the draft that replaced it. A busy list is the one
            // deliberate exception — it holds the rows of the mention that opened it until its own answer lands.
            const lists = yield* painted(page)
            assert.isTrue(
              lists.some(entry => entry.kinds.length > 0),
              `the probe recorded the lists the page painted (${viewport.name})`,
            )
            assert.isTrue(
              lists.some(entry => entry.busy && entry.kinds.includes('file')),
              `the list stayed open, marked busy, across the edits that retired its rows (${viewport.name})`,
            )
            for (const entry of lists) {
              if (entry.busy) continue
              const asked = Mentions.queryOf(entry.draft)
              const kind = asked === null ? undefined : /^(file|thread|agent):/u.exec(asked)?.[1]
              if (kind === undefined) continue
              assert.deepStrictEqual(
                entry.kinds.filter(paintedKind => paintedKind !== kind),
                [],
                `a list painted over ${JSON.stringify(entry.draft)} offered ${entry.kinds.join(', ')} (${viewport.name})`,
              )
            }
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then holds and releases mention lookups in two viewports.
      120_000,
    )
  })

  it('a pick names the row it landed on, and a row the list no longer holds inserts nothing', () => {
    const list = { query: 'src', rows: [mention('file', 'src/main.ts'), mention('agent', 'reviewer')], active: 0, error: '' }
    assert.strictEqual(MentionCompletion.chosen({ draft: 'read @src', list, key: 'mention:agent:reviewer' }), 'read @agent:reviewer ')
    assert.strictEqual(MentionCompletion.chosen({ draft: 'read @src', list, key: 'mention:file:src/main.ts' }), 'read @file:src/main.ts ')
    // A row the list does not hold is a row the person never saw: nothing is inserted on its behalf.
    assert.strictEqual(MentionCompletion.chosen({ draft: 'read @src', list, key: 'mention:file:src/other.ts' }), null)
  })

  it('an answer speaks for the draft in the field when it lands, not for the one that asked', () => {
    const answer = { query: 'sr', rows: [mention('file', 'src/main.ts')], error: '' }
    assert.strictEqual(MentionCompletion.arrived({ draft: 'read @sr', answer })?.rows.length, 1)
    // The same answer, after the draft narrowed past it: the rows answer a mention nobody is typing.
    assert.strictEqual(MentionCompletion.arrived({ draft: 'read @src/ma', answer }), null)
  })
})
