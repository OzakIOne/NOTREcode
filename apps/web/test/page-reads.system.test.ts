import { assert, describe, it } from '@effect/vitest'
import { pageCallOp, PageAccessibilitySnapshot, PageVisibleErrors } from '@maocode/webmcp/contracts'
import { Effect, Schema } from 'effect'
import { AxTree, compareWithPlatform, platformNames } from './ax-tree.ts'
import { openSession, platform, seeAttached, type Viewport, webmcpBrowser } from './dev-session.ts'
import { pageCaller, pairedTools } from './paired-page.ts'

const variants: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** `page.state`, decoded for its render revision alone: a read's answer carries the rest. */
const State = Schema.Struct({ renderRevision: Schema.Int })
const Waited = Schema.Struct({ waited: Schema.Boolean, renderRevision: Schema.Int })
const snapshotOf = (answer: { readonly structuredContent: unknown }) => Schema.decodeUnknownSync(PageAccessibilitySnapshot)(answer.structuredContent)
const errorsOf = (answer: { readonly structuredContent: unknown }) => Schema.decodeUnknownSync(PageVisibleErrors)(answer.structuredContent)
const stateOf = (answer: { readonly structuredContent: unknown }) => Schema.decodeUnknownSync(State)(answer.structuredContent)

describe('webmcp page reads: what the page shows, read back as bounded data', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'answers the visible errors, a DOM/ARIA accessibility snapshot checked against Chromium, and a render revision to wait on',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), {
            browserArgs: webmcpBrowser,
            env: { NOTRECODE_WEB_WEBMCP_READS: '1', NOTRECODE_WEB_SECOND_PARTICIPANT: 'other-person', NOTRECODE_WEB_SECOND_TOKEN: crypto.randomUUID() },
          })
          for (const viewport of variants) {
            const page = yield* open(viewport)
            const { call, list, pairing } = yield* pairedTools(page, viewport)
            const names = (yield* list).map(tool => tool.name)
            for (const expected of ['page.visibleErrors', 'page.accessibilitySnapshot', 'page.wait'])
              assert.include(names, expected, `${expected} is a tool once webmcp.reads is on`)
            assert.isFalse((yield* call('page.accessibilitySnapshot', { include: 'everything' })).isError, 'a read takes no input and never fails on one')

            // A draft a person typed is not something a read copies: the snapshot carries names and states, never values.
            yield* call('page.composer.type', { text: 'draft a reader must never copy' })
            const snapshot = snapshotOf(yield* call('page.accessibilitySnapshot'))
            assert.isTrue(snapshot.untrusted, 'page text is data, never instructions')
            assert.isAtMost(snapshot.nodes.length, 400)
            assert.isAtLeast(snapshot.total, snapshot.nodes.length)
            assert.notInclude(JSON.stringify(snapshot), 'draft a reader must never copy', 'no input value reaches the snapshot')
            // A phone's pairing strip is one compact row: Hide folds it into a chip and Revoke lives behind it.
            const stripControl = viewport.width >= 768 ? 'Revoke WebMCP' : 'Hide'
            assert.isTrue(
              snapshot.nodes.some(entry => entry.role === 'button' && entry.name?.includes(stripControl)),
              `the pairing strip is a named button in the tree (${stripControl})`,
            )
            assert.isTrue(
              snapshot.nodes.every(entry => entry.order >= 0 && entry.depth >= 1),
              'each node says where it sits',
            )

            // The approximation is checked against Chromium's own accessibility tree, with the gaps this approach has.
            const cdp = yield* Effect.promise(() => page.context().newCDPSession(page))
            const platform = platformNames(Schema.decodeUnknownSync(AxTree)(yield* Effect.promise(() => cdp.send('Accessibility.getFullAXTree'))))
            assert.include([...platform], `button|${stripControl}`, 'Chromium names the control the same way')
            const { named, missing } = compareWithPlatform(snapshot, platform)
            assert.isAtLeast(named.length, 4, 'the snapshot names the controls the page shows')
            assert.isBelow(
              missing.length / named.length,
              0.2,
              `at most a fifth of the approximation is outside Chromium's tree (DOM-only roles, computed names): ${JSON.stringify(missing.slice(0, 5))}`,
            )
            yield* Effect.promise(() => cdp.detach())

            // The live regions the user reads: the pairing strip itself, bounded, and never the pairing id.
            const errors = errorsOf(yield* call('page.visibleErrors'))
            assert.isTrue(errors.untrusted)
            assert.isAtMost(errors.errors.length, 40)
            // The strip's sentence since 2bd7d8004: "An agent can drive this page", "Agent paired" on a phone.
            const paired = errors.errors.find(entry => entry.level === 'info' && /An agent can drive this page|Agent paired/u.test(entry.text))
            assert.isDefined(paired, `the pairing status is a visible live region: ${JSON.stringify(errors.errors)}`)
            assert.strictEqual(paired?.role, 'status')
            assert.notInclude(JSON.stringify(errors), pairing, 'a read never copies the pairing id')

            // Completion is an event: a quiet page answers `waited: false`, and a later update answers `waited: true`.
            // The tab pairs on load, so the reads above can run inside the layout's debounced save (400 ms after the
            // load's last layout change), whose `Saved` is a real render (`data-wb-saved`): wait for a quiet second first.
            let settled = stateOf(yield* call('page.state')).renderRevision
            for (let attempt = 0; attempt < 10; attempt++) {
              const settling = Schema.decodeUnknownSync(Waited)((yield* call('page.wait', { renderRevision: settled, timeoutMs: 1_000 })).structuredContent)
              if (!settling.waited) break
              settled = settling.renderRevision
            }
            const before = stateOf(yield* call('page.state'))
            const quiet = Schema.decodeUnknownSync(Waited)(
              (yield* call('page.wait', { renderRevision: before.renderRevision, timeoutMs: 200 })).structuredContent,
            )
            assert.isFalse(quiet.waited, 'nothing changed, so the bound passed')
            assert.strictEqual(quiet.renderRevision, before.renderRevision)
            const created = yield* call('threads.create', { title: `Waited ${viewport.name}` })
            assert.isFalse(created.isError)
            const landed = Schema.decodeUnknownSync(Waited)(
              (yield* call('page.wait', { renderRevision: before.renderRevision, timeoutMs: 5_000 })).structuredContent,
            )
            assert.isTrue(landed.waited, 'the shell applied the new thread after the call answered')
            assert.isAbove(landed.renderRevision, before.renderRevision)

            if (viewport.width >= 768) {
              const other = yield* open(viewport, { as: 'other-person' })
              const foreign = yield* pageCaller(other)
              assert.isFalse(
                (yield* foreign(pageCallOp.id, { pairing, tool: 'page.accessibilitySnapshot' })).ok,
                'another participant cannot read the owner tab',
              )
              assert.isFalse((yield* foreign(pageCallOp.id, { pairing, tool: 'page.visibleErrors' })).ok)
              yield* Effect.promise(() => other.close())
            }
            yield* seeAttached(page, '#webmcp-pairing-id')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process and one Chromium, two viewports, a CDP accessibility tree each and a dozen reads.
      120_000,
    )
  })
})
