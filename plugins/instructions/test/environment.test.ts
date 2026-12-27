import { assert, describe, it } from '@effect/vitest'
import type { ReasoningEffort } from '@notrecode/runtime-contracts/reasoning-effort'
import { Effect, FileSystem, Path, Scope } from 'effect'
import { instructions, platform, tree } from './fixtures.ts'

/**
 * The environment block (`environment: true`) against a real temporary workspace: off leaves the documents exactly as
 * they are today, on adds one five-line document of the facts the caller knows, byte for byte the same on every turn.
 */
type Turn = { readonly model?: string; readonly reasoningEffort?: ReasoningEffort }

/** One resolution in `root`, reduced to what a prompt is built from. */
const documentsOf = (root: string, turn: Turn & { readonly environment?: boolean }) =>
  Effect.gen(function* () {
    const { resolve } = yield* instructions(turn.environment === undefined ? {} : { environment: turn.environment })
    const { documents } = yield* resolve({
      cwd: root,
      ...(turn.model === undefined ? {} : { model: turn.model }),
      ...(turn.reasoningEffort === undefined ? {} : { reasoningEffort: turn.reasoningEffort }),
    })

    return documents.map(document => ({ path: document.path, content: document.content, hash: document.hash }))
  })

/** One test's effect, on node's services, with its temporary workspace cleaned up after it. */
const checked = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) => effect.pipe(Effect.scoped, Effect.provide(platform))

/**
 * A workspace holding one AGENTS.md. Both resolutions of a test run in it, so an absolute path never makes two identical
 * documents look different.
 */
const workspace = tree({ 'AGENTS.md': '# Rules\n' })

const environmentOf = (documents: ReadonlyArray<{ readonly path: string; readonly content: string }>) =>
  documents.find(document => document.path === 'notrecode:environment')

describe('the environment block', () => {
  it.effect('is off by default: the documents are byte for byte the ones without it', () =>
    checked(
      Effect.gen(function* () {
        const root = yield* workspace
        const byDefault = yield* documentsOf(root, {})
        const turnedOff = yield* documentsOf(root, { environment: false })

        assert.deepStrictEqual(byDefault, turnedOff)
        assert.deepStrictEqual(
          byDefault.map(document => [document.path, document.content]),
          [[`${root}/AGENTS.md`, '# Rules\n']],
        )
        assert.isUndefined(environmentOf(byDefault))
      }),
    ),
  )

  it.effect('turned on, adds the five-line block naming the model, the provider, the effort and the workspace', () =>
    checked(
      Effect.gen(function* () {
        const root = yield* workspace
        const documents = yield* documentsOf(root, { environment: true, model: 'claude-code/opus', reasoningEffort: 'high' })

        assert.deepStrictEqual(
          environmentOf(documents)?.content,
          ['## Your environment', 'Model: claude-code/opus', 'Provider: claude-code CLI', 'Reasoning effort: high', `Workspace: ${root}`].join('\n'),
        )
      }),
    ),
  )

  it.effect('is byte for byte the same on a second turn', () =>
    checked(
      Effect.gen(function* () {
        const root = yield* workspace
        const turn = { environment: true, model: 'codex/gpt-5', reasoningEffort: 'medium' } as const
        const first = yield* documentsOf(root, turn)
        const second = yield* documentsOf(root, turn)

        assert.deepStrictEqual(environmentOf(first), environmentOf(second))
      }),
    ),
  )

  it.effect('changes exactly one line when the effort changes', () =>
    checked(
      Effect.gen(function* () {
        const root = yield* workspace
        const low = yield* documentsOf(root, { environment: true, model: 'vibe/mistral-large', reasoningEffort: 'low' })
        const high = yield* documentsOf(root, { environment: true, model: 'vibe/mistral-large', reasoningEffort: 'high' })
        const lines = (documents: typeof low) => (environmentOf(documents)?.content ?? '').split('\n')

        assert.deepStrictEqual(
          lines(low).filter((line, index) => line !== lines(high)[index]),
          ['Reasoning effort: low'],
        )
      }),
    ),
  )

  it.effect('leaves out a fact nobody knows, and names no provider it cannot prove', () =>
    checked(
      Effect.gen(function* () {
        const root = yield* workspace
        const bare = yield* documentsOf(root, { environment: true })
        assert.deepStrictEqual((environmentOf(bare)?.content ?? '').split('\n'), ['## Your environment', `Workspace: ${root}`])

        // An API model's provider stays out: the same prefix can be served by an API key or by a CLI that takes pairs.
        const api = yield* documentsOf(root, { environment: true, model: 'anthropic/claude-opus-5-5' })
        assert.deepStrictEqual((environmentOf(api)?.content ?? '').split('\n'), [
          '## Your environment',
          'Model: anthropic/claude-opus-5-5',
          `Workspace: ${root}`,
        ])
      }),
    ),
  )

  it.effect('never holds an account name, an address, a profile folder or a secret', () =>
    checked(
      Effect.gen(function* () {
        const root = yield* workspace
        const documents = yield* documentsOf(root, { environment: true, model: 'claude-code/opus', reasoningEffort: 'high' })
        const content = environmentOf(documents)?.content ?? ''

        for (const line of content.split('\n'))
          assert.match(line, /^(## Your environment|Model: [a-z0-9][\w.-]*\/?[\w.-]*|Provider: [a-z0-9-]+ CLI|Reasoning effort: [a-z]+|Workspace: \/.*)$/u)
        assert.notInclude(content, '@')
        assert.notInclude(content, 'secret:')
        assert.isAtMost(content.split('\n').length, 5)
      }),
    ),
  )

  it.effect('names no sign-in kind: a Codex or Claude Code CLI takes a subscription or an API key alike', () =>
    checked(
      Effect.gen(function* () {
        const root = yield* workspace

        for (const model of ['codex/gpt-5', 'claude-code/opus', 'vibe/mistral-large', 'copilot/gpt-5', 'antigravity/gemini-3-pro']) {
          const content = environmentOf(yield* documentsOf(root, { environment: true, model, reasoningEffort: 'high' }))?.content ?? ''

          assert.notInclude(content, 'subscription')
          assert.include(content, `Provider: ${model.slice(0, model.indexOf('/'))} CLI`)
        }
      }),
    ),
  )
})
