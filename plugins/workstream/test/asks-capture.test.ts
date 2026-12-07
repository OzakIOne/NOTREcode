import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { Effect, FileSystem, Path } from 'effect'
import { workstreamAsksCapture } from '../src/contracts.ts'
import { workstreamPlugin } from '../src/plugin.ts'

/**
 * `workstream.asks.capture` proposes the owner's asks (WH30): one per bullet or sentence, state open, `seen:` set,
 * annotations first and weighted above the bullets of their message. A proposal that paraphrases an open ask keeps that
 * ask's id in `dupe:` and is not counted twice. It writes nothing; the person confirms before anything moves.
 */

const asks = ['---', 'work: workstream', 'id: ws102030', '---', '# Asks', '', '- [ ] Files: reveal in Finder ^aaaa0001 state:open'].join('\n')

const scratchRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.makeDirectory(path.join(root, 'plans', 'work'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'plans', 'work', 'asks.md'), asks)
  return { root, database: path.join(yield* fs.makeTempDirectoryScoped(), 'workstream.db'), file: path.join(root, 'plans', 'work', 'asks.md') }
})

const messages = [
  {
    seq: 42851,
    text: 'Two things:\n- Files: reveal it in the Finder\n- An image link with a brace path hangs on "Reading the image…"',
  },
  { seq: 42852, text: 'Make the diff tree flat or a folder tree?' },
  { seq: 40000, text: 'Old message, before the cursor.' },
]

const annotations = [{ seq: 42033, text: 'The comment popover layout feels wrong', message: 42030 }]

describe('workstream.asks.capture', () => {
  it.effect('proposes one ask per bullet or sentence, annotations first, and writes nothing', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const view = yield* kernel.invoke(workstreamAsksCapture, {
          root: scratch.root,
          messages,
          annotations,
          cursor: 41000,
        })
        assert.strictEqual(view.applied, false)
        assert.deepStrictEqual(
          view.proposed.map(proposal => [proposal.text, proposal.state, proposal.seen]),
          [
            ['The comment popover layout feels wrong', 'open', '#42033'],
            ['Files: reveal it in the Finder', 'open', '#42851'],
            ['An image link with a brace path hangs on "Reading the image…"', 'open', '#42851'],
            ['Make the diff tree flat or a folder tree?', 'open', '#42852'],
          ],
        )
        const fs = yield* FileSystem.FileSystem
        assert.strictEqual(yield* fs.readFileString(scratch.file), asks, 'a capture without apply changes no file')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('gives a paraphrase of an open ask the same canonical id, and stable ids across runs', () =>
    Effect.gen(function* () {
      const scratch = yield* scratchRepository
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([workstreamPlugin()])
        const input = { root: scratch.root, messages: messages.slice(0, 1), annotations: [], cursor: 0 }
        const first = yield* kernel.invoke(workstreamAsksCapture, input)
        const second = yield* kernel.invoke(workstreamAsksCapture, input)
        assert.deepStrictEqual(
          first.proposed.map(proposal => proposal.id),
          second.proposed.map(proposal => proposal.id),
          'the same messages give the same ids',
        )
        const reveal = first.proposed.find(proposal => proposal.text.startsWith('Files: reveal'))
        assert.strictEqual(reveal?.dupe, 'aaaa0001', 'the seeded open ask is the canonical one, not counted twice')
        assert.match(reveal?.id ?? '', /^[0-9a-hjkmnp-tv-z]{8}$/u)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: scratch.database })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
