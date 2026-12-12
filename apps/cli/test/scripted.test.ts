import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { ModelRequest, ScriptedStep } from '@maocode/models'
import { ConfigProvider, Effect, FileSystem, Path } from 'effect'
import { loadScriptedTurns } from '../src/scripted.ts'

const load = (turns: ReadonlyArray<object>) => Effect.map(loadScript(turns), scripted => scripted?.turns)

const loadScript = (turns: ReadonlyArray<object> | { readonly turns: ReadonlyArray<object>; readonly model?: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-scripted-' })
    const file = path.join(directory, 'turns.json')
    yield* fs.writeFileString(file, JSON.stringify(turns))
    return yield* loadScriptedTurns.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ NOTRECODE_SCRIPTED_MODEL: file }))))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const ask = (first: string): ModelRequest => ({ model: 'scripted/default', messages: [{ role: 'user', content: first }] })

/** Plays the call at `index` the way the scripted provider does: the step at the call's position, applied to the request. */
const play = (steps: ReadonlyArray<ScriptedStep> | undefined, index: number, request: ModelRequest) => {
  const step = steps?.[index]
  return typeof step === 'function' ? step(request) : step
}

describe('NOTRECODE_SCRIPTED_MODEL', () => {
  it.effect('turns with `match` answer their own conversation whatever order the calls interleave in', () =>
    Effect.gen(function* () {
      const steps = yield* load([
        { match: 'coordinate', text: ['c1'] },
        { match: 'coordinate', text: ['c2'] },
        { match: 'haiku', text: ['h1'] },
      ])
      // The subagent's call arrives between the coordinator's two: a flat script would hand it `c2`.
      assert.deepStrictEqual(play(steps, 0, ask('coordinate the work'))?.text, ['c1'])
      assert.deepStrictEqual(play(steps, 1, ask('write a haiku'))?.text, ['h1'])
      assert.deepStrictEqual(play(steps, 2, ask('coordinate the work'))?.text, ['c2'])
    }),
  )

  it.effect('a subagent is routed by its own task, not by the lineage turn naming its coordinator', () =>
    Effect.gen(function* () {
      const steps = yield* load([
        { match: 'coordinate', text: ['c1'] },
        { match: 'coordinate', text: ['c2'] },
        { match: 'haiku', text: ['h1'] },
      ])
      const lineage =
        '<thread-lineage>\nYou are working in a thread started from another thread. It comes from: "coordinate the work" (t-1).\n</thread-lineage>'
      const child: ModelRequest = {
        model: 'scripted/default',
        messages: [
          { role: 'user', content: lineage },
          { role: 'user', content: 'write a haiku' },
        ],
      }
      assert.deepStrictEqual(play(steps, 0, ask('coordinate the work'))?.text, ['c1'])
      assert.deepStrictEqual(play(steps, 1, child)?.text, ['h1'])
      assert.deepStrictEqual(play(steps, 2, ask('coordinate the work'))?.text, ['c2'])
    }),
  )

  it.effect('a file that names its model starts a turn that names none on it', () =>
    Effect.gen(function* () {
      // A scripted turn has no `models.recommend` to ask, so the file itself says which model its turns start on.
      const named = yield* loadScript({ turns: [{ text: ['one'] }], model: 'alt' })
      assert.strictEqual(named?.model, 'scripted/alt')
      const bare = yield* loadScript({ turns: [{ text: ['one'] }] })
      assert.strictEqual(bare?.model, undefined)
    }),
  )

  it.effect('a conversation another process already answered resumes at its next `match` turn, not its first', () =>
    Effect.gen(function* () {
      // A fresh process (`mao runs approve` resuming a parked turn) reads the script again: without the skip it replayed
      // the tool call that parked the run, which parked it again, forever.
      const steps = yield* load([
        { match: 'record', toolCalls: [{ name: 'fs_write', params: { path: 'a.md', content: 'a' } }] },
        { match: 'record', text: ['Done.'] },
      ])
      const resumed: ModelRequest = {
        model: 'scripted/default',
        messages: [
          { role: 'user', content: 'record the note' },
          { role: 'assistant', content: [{ _tag: 'ToolCall', id: 'call-1', name: 'fs_write', params: { path: 'a.md', content: 'a' } }] },
          { role: 'tool', content: [{ _tag: 'ToolResult', id: 'call-1', name: 'fs_write', result: 'ok', isError: false }] },
        ],
      }
      assert.deepStrictEqual(play(steps, 0, resumed)?.text, ['Done.'])
    }),
  )

  it.effect('without `match` the script stays a flat queue; a bad pattern is refused with a hint', () =>
    Effect.gen(function* () {
      const flat = yield* load([{ text: ['one'] }, { text: ['two'] }])
      assert.deepStrictEqual(play(flat, 1, ask('anything'))?.text, ['two'])
      const bad = yield* Effect.flip(load([{ match: '(', text: ['x'] }]))
      assert.include(bad.message, 'is not a regular expression')
    }),
  )
})
