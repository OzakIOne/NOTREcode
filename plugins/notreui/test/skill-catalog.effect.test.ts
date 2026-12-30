import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { iconClass, toneOf } from '../src/ui/components/content-rich.ts'
import { ProgramCheck } from '../src/check.ts'
import { Catalog } from '../src/lang/catalog.ts'

/**
 * The skill's Catalog section and `lang/catalog.ts` are one list written twice: the signatures are prose, because a renderer
 * reads its arguments leniently and declares none. These claims keep the two equal, in both directions.
 */
const catalogSection = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const skill = yield* fs.readFileString(decodeURIComponent(new URL('../skill/notreui/SKILL.md', import.meta.url).pathname))

  return skill.slice(skill.indexOf('\n## Catalog\n'), skill.indexOf('\n## Card actions'))
})

const lineOf = (section: string, start: string) => section.split('\n').find(line => line.startsWith(start)) ?? ''
const codeWords = (line: string) => [...line.matchAll(/`([^`]+)`/gu)].map(match => match[1] ?? '')

describe('the catalog the skill teaches', () => {
  it('accepts copyable report rows and flags numeric references that could lose digits', () => {
    assert.isTrue(ProgramCheck.check('root = Card("Work", [Runs([["Unit", "000123", "done"]])])').ok)
    assert.isNotEmpty(ProgramCheck.check('root = Card("Work", [Runs([["Unit", 123]])])').problems)
    assert.isTrue(ProgramCheck.check('root = Card("Work", [Changes([["src/a.ts", 12, 3, "added"]])])').ok)
    assert.isNotEmpty(ProgramCheck.check('root = Card("Work", [Changes([["src/a.ts", 1.5]])])').problems)
  })

  it('refuses the old Changes shape, negative or fractional counts, and more failures than the failed count', () => {
    const problemsOf = (expr: string) => ProgramCheck.check(`root = Card("T", [${expr}])`).problems
    const changesLine = 'Changes: use Changes([["src/file.ts", 12, 3, "added"]]). Path, added lines, removed lines, status. Revisions go in a List.'
    assert.deepStrictEqual(problemsOf('Changes([["Fix", "src/a.ts", "edited"]])'), [changesLine])
    assert.deepStrictEqual(problemsOf('Changes([["src/a.ts", -1]])'), [changesLine])
    assert.deepStrictEqual(problemsOf('Changes([["src/a.ts", 1.5]])'), [changesLine])
    assert.include(problemsOf('TestRun([-1, 0])').join('\n'), 'TestRun: use TestRun(')
    assert.include(problemsOf('TestRun([0, 0, 1.5])').join('\n'), 'TestRun: use TestRun(')
    assert.deepStrictEqual(problemsOf('TestRun([0, 1], "1s", [["src/a.test.ts:1", "a", "b"], ["src/c.test.ts:2", "c", "d"]])'), [
      'TestRun: 2 failures are listed but the count says 1 failed.',
    ])
    assert.deepStrictEqual(problemsOf('TestRun([0, 1])'), [])
    assert.deepStrictEqual(problemsOf('TestRun([0, 0], "1s", [], [["src/a.test.ts", 12]])'), [])
    assert.include(problemsOf('TestRun([1, 0], "1s", [["src/a.test.ts", 12]])').join('\n'), 'TestRun: use TestRun(')
    assert.deepStrictEqual(problemsOf('TestRun([1, 0], "1s", null, [["src/a.test.ts", 12]])'), [])
    assert.deepStrictEqual(problemsOf('TestRun([0, 1], [["src/a.test.ts:1", "a"]])'), [])
  })

  it.effect('shows a signature for every component the catalog names, and for nothing else', () =>
    Effect.gen(function* () {
      const section = yield* catalogSection
      // Quoted text first: a label such as "Ana (Design)" is an example value, never a component.
      const signatures = new Set([...section.replace(/"[^"\n]*"/gu, '""').matchAll(/\b([A-Z][A-Za-z]+)\(/gu)].map(match => match[1] ?? ''))
      const drawn = Catalog.names().filter(name => !Catalog.aliases.has(name))
      assert.deepStrictEqual(
        drawn.filter(name => !signatures.has(name)),
        [],
        'registered, but the skill shows no signature',
      )
      assert.deepStrictEqual(
        [...signatures].filter(name => Catalog.canonicalName(name) === null),
        [],
        'taught, but the catalog does not name it',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names every alias with the component it draws', () =>
    Effect.gen(function* () {
      const section = yield* catalogSection
      const taught = new Map(
        [...lineOf(section, '- Aliases:').matchAll(/((?:`\w+`\/)*`\w+`) = ((?:`\w+`\/)*`\w+`)/gu)].flatMap(match => {
          const targets = codeWords(match[2] ?? '')
          return codeWords(match[1] ?? '').map((alias, index) => [alias, targets[index] ?? targets[0] ?? ''] as const)
        }),
      )
      // The Layout and Content lines teach these four next to the component they stand for.
      const inline = ['Surface', 'Title', 'Heading', 'Caption']
      for (const name of inline) assert.include(section, `\`${name}(`)
      assert.deepStrictEqual([...taught].sort(), [...Catalog.aliases].filter(([alias]) => !inline.includes(alias)).sort())
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names what was left out, and only tones and icons that draw', () =>
    Effect.gen(function* () {
      const section = yield* catalogSection
      const leftOut = codeWords(lineOf(section, 'Not in the catalog:').split('. ')[0] ?? '')
      assert.deepStrictEqual([...leftOut].sort(), [...Catalog.notPorted].sort())
      const tones = codeWords(lineOf(section, 'Tones:'))
      const icons = codeWords(lineOf(section, 'Icons'))
      assert.isAbove(tones.length, 5)
      assert.isAbove(icons.length, 5)
      assert.deepStrictEqual(
        tones.filter(tone => toneOf(tone) === null),
        [],
      )
      assert.deepStrictEqual(
        icons.filter(icon => iconClass(icon) === null),
        [],
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
