import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { contributeUi, type ThemeContribution, type UiDeclaration } from '../src/ui.ts'
import { uiContributions } from '../src/ui-contribution.ts'
import { uiHostPlugin } from '../src/ui-host.ts'

/**
 * What one read of `ui.contributions` carries. The page reads this catalog once per boot, and the themes are the part of
 * it nothing draws at boot (the theme picker, the theme painter and Settings › Appearance ask for them alone), so a page
 * load says `themes: 'without'`: 23 themes were 18,814 B of a 158,684 B answer (2027-01-02).
 */

const roles = {
  bg: '#0b1d26',
  panel: '#10242e',
  raised: '#152b36',
  selected: '#1b323d',
  line: '#213842',
  border: '#2b434e',
  borderStrong: '#3c5560',
  strong: '#5d7883',
  faint: '#87a2ad',
  muted: '#9db6c0',
  text: '#e3f1f6',
  accent: '#5fc4dd',
  onAccent: '#0b1d26',
  success: '#65c67d',
  warning: '#dca331',
  danger: '#fa8880',
  info: '#6ab6f0',
}

const nightReef: ThemeContribution = {
  _tag: 'Theme',
  plugin: 'graph',
  id: 'night-reef',
  title: 'Night Reef',
  provenance: { source: 'test', license: 'MIT' },
  dark: { colors: roles },
}

const kind = (options: { readonly id: string; readonly multiple?: boolean }): UiDeclaration => ({
  _tag: 'PanelKind',
  plugin: 'graph',
  id: options.id,
  title: 'Graph',
  ...(options.multiple === undefined ? {} : { multiple: options.multiple }),
  source: { _tag: 'Module', path: 'ui/graph.js' },
})

const command = (options: { readonly id: string; readonly authority?: 'human' | 'any' }): UiDeclaration => ({
  _tag: 'PageCommand',
  plugin: 'graph',
  id: options.id,
  title: 'Copy the graph',
  description: "Puts the graph on the page's clipboard.",
  input: { type: 'object', properties: {}, additionalProperties: false },
  ...(options.authority === undefined ? {} : { authority: options.authority }),
  run: { _tag: 'Copy', operation: 'graph.text', input: {}, field: 'text' },
})

const entries: ReadonlyArray<UiDeclaration> = [
  nightReef,
  kind({ id: 'graph.default' }),
  kind({ id: 'graph.many', multiple: true }),
  kind({ id: 'graph.one', multiple: false }),
  command({ id: 'page.graph.copy' }),
  command({ id: 'page.graph.copyhuman', authority: 'human' }),
  command({ id: 'page.graph.copyany', authority: 'any' }),
]

const graph = definePlugin({ id: 'graph', version: '1.0.0', setup: Effect.succeed([contributeUi({ plugin: 'graph', entries })]) })

const read = Effect.gen(function* () {
  const kernel = yield* makeKernel([uiHostPlugin(), graph])

  return {
    encoded: (input: typeof uiContributions.input.Type) => kernel.invokeEncoded(uiContributions.id, input),
    typed: (input: typeof uiContributions.input.Type) => kernel.invoke(uiContributions, input),
  }
}).pipe(Effect.provide(NodeServices.layer))

/** The entries of an answer, each read as its own JSON object: the answer is every kind's, so an assertion names one. */
const entriesOf = (sent: Schema.Json) => (Array.isArray(sent) ? sent.filter(Schema.is(Schema.JsonObject)) : [])

/** The ids one kind of entry in an answer, in order, so an assertion names what it reads. */
const idsOf = (sent: Schema.Json, tag: string) => entriesOf(sent).flatMap(entry => (entry['_tag'] === tag ? [String(entry['id'])] : []))

describe('the ui.contributions answer', () => {
  it.effect('sends every kind to a reader that names no themes, as every reader outside the page asks', () =>
    Effect.gen(function* () {
      const { encoded } = yield* read
      const sent = yield* encoded({})
      assert.deepStrictEqual(idsOf(sent, 'Theme'), ['night-reef'])
      assert.deepStrictEqual(idsOf(sent, 'PanelKind'), ['graph.default', 'graph.many', 'graph.one'])
      assert.deepStrictEqual(idsOf(sent, 'PageCommand'), ['page.graph.copy', 'page.graph.copyhuman', 'page.graph.copyany'])
    }),
  )

  it.effect("leaves the themes out of a page's boot read, which draws none of them", () =>
    Effect.gen(function* () {
      const { encoded } = yield* read
      const sent = yield* encoded({ evaluated: false, themes: 'without' })
      assert.deepStrictEqual(idsOf(sent, 'Theme'), [], 'the shell registers every kind but a theme')
      assert.deepStrictEqual(idsOf(sent, 'PanelKind'), ['graph.default', 'graph.many', 'graph.one'], 'the kinds it does register stay')
      assert.deepStrictEqual(idsOf(sent, 'PageCommand'), ['page.graph.copy', 'page.graph.copyhuman', 'page.graph.copyany'])
    }),
  )

  it.effect('answers the theme picker, the theme painter and Settings › Appearance the themes alone', () =>
    Effect.gen(function* () {
      const { encoded } = yield* read
      const sent = yield* encoded({ themes: 'only' })
      assert.deepStrictEqual(idsOf(sent, 'Theme'), ['night-reef'])
      assert.deepStrictEqual(idsOf(sent, 'PanelKind'), [])
      assert.deepStrictEqual(idsOf(sent, 'PageCommand'), [])
    }),
  )

  it.effect('leaves out a value its reader takes as the default: authority human, and a kind that opens more than once', () =>
    Effect.gen(function* () {
      const { encoded, typed } = yield* read
      const sent = entriesOf(yield* encoded({}))
      assert.deepStrictEqual(
        sent.flatMap(entry => ('multiple' in entry ? [[entry['id'], entry['multiple']]] : [])),
        [['graph.one', false]],
        'a kind that opens more than once is what a reader assumes; the one that does not says so, and only it',
      )
      assert.deepStrictEqual(
        sent.flatMap(entry => ('authority' in entry ? [[entry['id'], entry['authority']]] : [])),
        [['page.graph.copyany', 'any']],
        'a command a person decides is what a reader assumes; an agent may run one, and only that one says so',
      )
      assert.deepStrictEqual(
        (yield* typed({})).flatMap(entry =>
          entry._tag === 'PanelKind' ? [[entry.id, entry.multiple ?? true]] : entry._tag === 'PageCommand' ? [[entry.id, entry.authority ?? 'human']] : [],
        ),
        [
          ['graph.default', true],
          ['graph.many', true],
          ['graph.one', false],
          ['page.graph.copy', 'human'],
          ['page.graph.copyhuman', 'human'],
          ['page.graph.copyany', 'any'],
        ],
        'a page reads the same values it read before they were left out',
      )
    }),
  )
})
