// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Story } from '@effect/ui/testing'
import type { SkillDetail, SkillSummary } from '@notrecode/skills/contracts'
import { Effect } from 'effect'
import { LoadNotes, LoadProposals, MemoryMessage, MemoryNoDeps, memoryUrl, Search as SearchNotes } from '@notrecode/memory/ui/memory'
import { LoadDetail, LoadHistory, LoadSkills, SkillsMessage, SkillsNoDeps, skillsUrl } from '@notrecode/skills/ui/skills'

/**
 * The Memory and Skills sections keep nothing shareable to themselves: the search over the notes and the skill whose
 * instructions are open are the address bar's (`url-state.ts`), so a reload and Back/Forward land on the same panel.
 * Each case drives the view's own typed message — never a simulated keystroke — and hands it exactly the message its
 * `popstate` subscription sends, which is how the surfaces table (`url-state-surfaces.test.ts`) proves the rest.
 *
 * Rule 7 stays intact: two panels of one island each keep their own drafts and their own answer, and a panel follows the
 * address bar only when the address bar tells it to.
 */

/** The address bar moved to a search: what a reload boots on and what Back and Forward leave behind. */
const at = (search: string) => globalThis.history.replaceState(null, '', search === '' ? '/' : `/${search}`)

/** The address bar's search as it stands. */
const search = () => globalThis.location.search

const skill = (name: string, origin: SkillSummary['origin'] = 'installed'): SkillSummary => ({
  name,
  description: `${name} tells you how to do it`,
  origin,
  path: `/home/me/.notrecode/skills/${name}`,
  files: ['SKILL.md'],
  pack: null,
})

const detail = (name: string): SkillDetail => ({
  ...skill(name),
  instructions: 'Run the failing test first, then make it pass.',
  contents: null,
})

/** The commits a drawn skill asks for next (`skills.history`). */
const loadedHistory = (name: string) => SkillsMessage.LoadedHistory({ history: { name, source: 'checkout', commits: [], reason: null } })

describe('Memory and Skills keep their search and their open item in the address bar', () => {
  it.effect('the memory search a reload opens, the write a keystroke makes, and Back over it', () =>
    Effect.gen(function* () {
      at('?p.memory.q=release+notes')
      const panel = yield* Story.make(MemoryNoDeps, {})
      panel
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .resolve(LoadProposals, MemoryMessage.LoadedProposals({ proposals: [] }))
        // The panel reads its fields through the mount `PanelUrl` hands it; the scene is the one that answers it.
        .resolve(memoryUrl.reading, { kind: '', q: 'release notes', view: 'notes' })
        .expectExact(SearchNotes.make({ query: 'release notes', archived: false }))
        .resolve(SearchNotes, MemoryMessage.Searched({ query: 'release notes', hits: [] }))
      assert.strictEqual(panel.model.query, 'release notes', 'a reload boots on the search the URL names')
      assert.isFalse(panel.model.busy)

      // Typing is the address bar's: it carries the letters a reload opens, before the search runs.
      panel.send(MemoryMessage.TypedQuery({ value: 'build notes' }))
      // The scene stands for the panel's `WriteUrl` command: the write commits the address bar and the command settles.
      Effect.runSync(memoryUrl.write({ kind: '', q: 'build notes', view: 'notes' }))
      panel.resolve(memoryUrl.writing, undefined)
      assert.include(search(), 'p.memory.q=build+notes')

      // Back: the address bar names no search again, and the island draws the newest notes.
      at('')
      panel.send(MemoryMessage.ReadUrl({ kind: '', q: '', view: 'notes' }))
      assert.strictEqual(panel.model.query, '')
      assert.isNull(panel.model.hits)
    }),
  )

  it.effect('the skill whose instructions a reload opens', () =>
    Effect.gen(function* () {
      at('?p.skills.skill=tdd')
      const panel = yield* Story.make(SkillsNoDeps, {})
      panel
        .resolve(LoadSkills, SkillsMessage.Loaded({ skills: [skill('tdd'), skill('repo-map', 'project')] }))
        .resolve(skillsUrl.reading, { q: '', skill: 'tdd' })
        .expectExact(LoadDetail.make({ name: 'tdd' }))
        .resolve(LoadDetail, SkillsMessage.LoadedDetail({ detail: detail('tdd') }))
        .resolve(LoadHistory, loadedHistory('tdd'))
      assert.strictEqual(panel.model.detail?.name, 'tdd', 'a reload opens the skill the URL names')
      assert.isFalse(panel.model.busy)
    }),
  )

  it.effect('Show writes the skill it opened, Back closes it, and Forward reads it again', () =>
    Effect.gen(function* () {
      at('')
      const panel = yield* Story.make(SkillsNoDeps, {})
      panel.resolve(LoadSkills, SkillsMessage.Loaded({ skills: [skill('tdd')] }))
      panel.resolve(skillsUrl.reading, { q: '', skill: '' })
      panel.send(SkillsMessage.ClickedShow({ name: 'tdd' }))
      Effect.runSync(skillsUrl.write({ skill: 'tdd' }))
      panel.resolve(skillsUrl.writing, undefined).expectExact(LoadDetail.make({ name: 'tdd' }))
      panel.resolve(LoadDetail, SkillsMessage.LoadedDetail({ detail: detail('tdd') })).resolve(LoadHistory, loadedHistory('tdd'))
      assert.include(search(), 'p.skills.skill=tdd', 'Show puts the open skill in the address bar')
      assert.strictEqual(panel.model.detail?.name, 'tdd')

      // Back: the address bar names no skill, and the instructions go with it.
      at('')
      panel.send(SkillsMessage.OpenedByUrl({ query: '', name: '' }))
      assert.strictEqual(panel.model.detail, null)

      // Forward: the skill again, read again from `skills.get`.
      at('?p.skills.skill=tdd')
      panel.send(SkillsMessage.OpenedByUrl({ query: '', name: 'tdd' })).expectExact(LoadDetail.make({ name: 'tdd' }))
      panel.resolve(LoadDetail, SkillsMessage.LoadedDetail({ detail: detail('tdd') })).resolve(LoadHistory, loadedHistory('tdd'))
      assert.strictEqual(panel.model.detail?.name, 'tdd')
    }),
  )

  it.effect('a second panel keeps its own search, its own answer and its own drafts', () =>
    Effect.gen(function* () {
      at('?p.memory.q=release+notes')
      const first = yield* Story.make(MemoryNoDeps, {})
      first
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .resolve(LoadProposals, MemoryMessage.LoadedProposals({ proposals: [] }))
        .resolve(memoryUrl.reading, { kind: '', q: 'release notes', view: 'notes' })
        .resolve(SearchNotes, MemoryMessage.Searched({ query: 'release notes', hits: [] }))
      const second = yield* Story.make(MemoryNoDeps, {})
      second
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .resolve(LoadProposals, MemoryMessage.LoadedProposals({ proposals: [] }))
        .resolve(memoryUrl.reading, { kind: '', q: 'release notes', view: 'notes' })
        .resolve(SearchNotes, MemoryMessage.Searched({ query: 'release notes', hits: [] }))
      assert.strictEqual(second.model.query, 'release notes', 'both panels open on the search the link names')

      second.send(MemoryMessage.TypedQuery({ value: 'build notes' }))
      Effect.runSync(memoryUrl.write({ kind: '', q: 'build notes', view: 'notes' }))
      second.resolve(memoryUrl.writing, undefined)
      assert.include(search(), 'p.memory.q=build+notes')
      assert.strictEqual(first.model.query, 'release notes', "one panel's keystroke never rewrites the other's search")

      // The drafts are each panel's: the note one is writing is not the note the other is writing.
      first.send(MemoryMessage.TypedText({ value: 'Use pnpm, not npm.' }))
      assert.strictEqual(second.model.text, '')
      // Typing clears the answer the panel no longer draws: the first panel keeps the answer it was handed.
      assert.deepStrictEqual(first.model.hits, [], 'the first panel keeps its own answer')
      assert.isNull(second.model.hits, 'the second panel dropped the answer its new words no longer ask for')
    }),
  )
})
