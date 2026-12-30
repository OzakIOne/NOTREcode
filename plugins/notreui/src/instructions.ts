import { instructionsResolve } from '@notrecode/instructions/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { ContentHash } from '@notrecode/kernel/hash'
import { Effect } from 'effect'

/** The card the paragraph teaches with: the four cases it names, in shapes an agent can copy without a lookup. */
export const exampleProgram = [
  'root = Card("Build speed", [stats, table, lint, types])',
  'stats = Metrics([Metric("Tests passed", 412, "+8"), Metric("Failed", 2)])',
  'table = Table(["Step", "Before", "After"], [["Lint", "41 s", "9 s"], ["Types", "3 min", Badge("failed", "danger")]])',
  'lint = Progress("Lint agent", 100, "done", "success")',
  'types = Progress("Types agent", 60, "6 of 10 files")',
].join('\n')

/**
 * The one paragraph every thread's instructions carry while NOTREui is on: when a card is the better answer, one program
 * to copy for those cases, and where the rest is (the `notreui` skill, `notreui.check`). Every turn pays for it, so the
 * catalog and the rules stay in the skill.
 */
export const instructionsText = (options: { readonly advises: boolean } = { advises: false }): string =>
  [
    '## NOTREui cards',
    '',
    'NOTREcode draws a card from a hidden comment at the end of your reply. Add one when the person will scan the answer rather than read it:',
    '- a status with numbers: `Metrics`',
    '- options compared, or values before and after: `Table`, at most 4 columns of short cells',
    '- the progress of several agents or jobs: one `Progress` each',
    '- a test run: `TestRun([14, 1, 2], "6.3s", [["src/a.test.ts:18", "test name", "message"]])`; changed files: `Changes([["src/a.ts", 12, 3]])`',
    '- For several runs, threads, files or revisions use `List([Item("Unit", "ID", "passed", null, copy("ID"))])`. Copy the exact reference. This pattern needs no lookup.',
    '- a change over time: `LineChart("Title", ["Mon", "Tue"], [Series("Runs", [3, 5])])`',
    '',
    `<!--notreui\n${exampleProgram}\n-->`,
    '',
    'Use one `name = Component(…)` per line, `root` first, only the parts you need, no code fence around it. Summarize in 1–3 standalone sentences. Avoid duplicate Markdown tables. Tones: `success`, `warning`, `danger`, `info`.',
    'No card for an explanation, code, a single fact, a short answer or text to copy. A card never asks: use `questions.ask`.',
    'The cases above need no lookup. For any other component, read the `notreui` skill (`skills.get`) and validate the program with `notreui.check`; if your tool list lacks them, run them by id through `tools.call`.',
    ...(options.advises
      ? ['When a card helps but you hesitate between components, `notreui.suggest` names some from one sentence describing the data. Not for every card.']
      : []),
  ].join('\n')

/** Adds the paragraph to every resolution, as a global document of its own. */
export const notreuiInstructions = (options: { readonly advises: boolean }) => {
  const content = instructionsText(options)
  const document = {
    path: 'notrecode:notreui',
    scope: 'global' as const,
    content,
    reason: { _tag: 'Contributed' as const, plugin: 'notreui' },
    hash: ContentHash.short(content),
  }
  return contribute(instructionsResolve).finalize({
    name: 'notreui-paragraph',
    map: output => Effect.succeed({ ...output, documents: [...output.documents, document] }),
  })
}
