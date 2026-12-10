import type { ExternalProtocol, ExternalToolView } from '@maocode/agent-runtime-contracts'
import type { ApprovalView, ToolView } from '@maocode/runtime-contracts/ui'

/** The groups maocode's own tools count in (tools-core), so a CLI's calls group with them: "Ran 2 commands". */
export const cliActivity = {
  ran: { verb: 'Ran', one: 'command', many: 'commands' },
  read: { verb: 'Read', one: 'file', many: 'files' },
  wrote: { verb: 'Wrote', one: 'file', many: 'files' },
  edited: { verb: 'Edited', one: 'file', many: 'files' },
  searched: { verb: 'Searched', one: 'time', many: 'times' },
} as const satisfies Record<string, NonNullable<ExternalToolView['activity']>>

/** The rows `codexEvents` and the app-server post (`shell`, `file_change`, `web_search`). */
export const codexToolViews: ReadonlyArray<ExternalToolView> = [
  { tool: 'shell', label: 'Run', summary: ['{input.command}'], result: ['exit {output.exitCode}', '{output.status}'], activity: cliActivity.ran },
  { tool: 'file_change', label: 'Edit', result: ['{output.status}'], activity: cliActivity.edited },
  { tool: 'web_search', label: 'Search the web', summary: ['{input.query}'], activity: cliActivity.searched },
]

/** The `ToolView` contributions of the runtime `plugin` for its protocol's tools. */
export const cliToolViews = (plugin: string, protocol: ExternalProtocol): ReadonlyArray<ToolView> =>
  (protocol.toolViews ?? []).map(view => ({ _tag: 'ToolView', plugin, id: `${plugin}.view.${view.tool}`, ...view }))

/** The tool a run waits on while the CLI's question is open (`turn.ts`): its approval card offers the question's answers. */
export const cliQuestionTool = 'question'

/**
 * A run waiting on a CLI's question is answered, not approved: the web card shows the question's choices in place
 * (`question: true`), Answer opens the thread's Questions panel on it, and Skip approves the wait, which withdraws the
 * question and hands the CLI an empty answer.
 */
export const cliQuestionApprovalView = (plugin: string): ApprovalView => ({
  _tag: 'ApprovalView',
  plugin,
  id: `${plugin}.approval.${cliQuestionTool}`,
  tool: cliQuestionTool,
  decide: false,
  question: true,
  actions: [
    {
      label: 'Answer',
      command: 'page.panel.open',
      input: { kind: 'questions.questions', params: { thread: '$threadId' } },
      primary: true,
      cli: 'mao questions list --thread $threadId',
      hint: 'Opens this thread’s Questions panel',
      formLabel: 'See all questions',
    },
    {
      label: 'Skip',
      command: 'runs.approve',
      input: { runId: '$runId' },
      quiet: true,
      cli: 'mao runs approve $runId',
      hint: 'The agent continues without an answer',
    },
  ],
})
