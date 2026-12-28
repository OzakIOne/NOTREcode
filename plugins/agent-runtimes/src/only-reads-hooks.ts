/* oxlint-disable antislop/no-export-bag -- the deny builder and guard are boundary exports the reading-hold and tool-list hooks share; a namespace class would only wrap them. */
import type { ReadingHold } from '@notrecode/agent-runtime-contracts/protocol'
import { OnlyReads } from '@notrecode/runtime-contracts/only-reads'
import { shellQuote } from './shell-quote.ts'

/**
 * What a CLI is started with while its thread only reads. The hooks are static `sh`: they answer when no server runs, and
 * they are the same line for every thread, because Codex trusts a hook by its text.
 */

export const claudeDeny = (event: 'PreToolUse', reason: string) =>
  `printf '%s\\n' ${shellQuote(JSON.stringify({ hookSpecificOutput: { hookEventName: event, permissionDecision: 'deny', permissionDecisionReason: reason } }))}`

/** Reads the hook's whole input before it answers: a CLI may report a hook that closed its input early as failed. */
const denyAll = `cat >/dev/null; ${claudeDeny('PreToolUse', OnlyReads.cliRefusal)}`

/**
 * Claude Code's own tools that change nothing outside the session, or start what the hooks and the shell program also
 * hold (`Bash`, `Agent`, `Skill`). A tool this list does not name is refused, so one a later version adds is too.
 */
const claudeReadingTools = [
  'Read',
  'Glob',
  'Grep',
  'BashOutput',
  'TaskOutput',
  'KillShell',
  'TaskStop',
  'Agent',
  'Task',
  'Skill',
  'TodoWrite',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
  'ToolSearch',
  'WebFetch',
  'WebSearch',
  'AskUserQuestion',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
] as const

const claudeHook = (script: string) => ({ type: 'command', command: '/bin/sh', args: ['-c', script] })
/** `onFailure: block`: a hook that cannot start, fails or runs past its limit refuses the call. */
export const claudeGuard = (matcher: string, script: string) => ({ matcher, hooks: [{ ...claudeHook(script), onFailure: 'block' }] })

/** An agent's own words reach the hook with their quotes escaped, so an unescaped key is the call's own argument. */
const asksForWorktree = `grep -Eq '(^|[^\\\\])"isolation"[[:space:]]*:'`

/**
 * The part of Claude Code's `--settings` that holds a session to reading. Its tools and prompt stay byte for byte those of
 * the parent thread (measured, claude 2.1.354), so the fork keeps the parent's cached context; a permission rule or a
 * stricter permission mode would change them. Without a shell program `Bash` is refused like every other writing tool.
 */
export const claudeReadingSettings = (hold: ReadingHold, gateway: string | undefined) => {
  const allowed = [
    ...claudeReadingTools,
    ...(hold.shell === null ? [] : ['Bash']),
    // NOTREcode's own tools: the server refuses their changes itself (`plugins/mcp/src/server.ts`).
    ...(gateway === undefined ? [] : [`mcp__${gateway}__.*`]),
  ]
  const deny = claudeDeny('PreToolUse', OnlyReads.cliRefusal)
  return {
    // A person's `disableAllHooks` would switch these hooks off with their own.
    disableAllHooks: false,
    hooks: {
      PreToolUse: [
        claudeGuard(`^(?!(?:${allowed.join('|')})$)`, denyAll),
        claudeGuard('Agent|Task', `if ${asksForWorktree}; then ${deny}; fi`),
        ...(hold.shell === null ? [] : [claudeGuard('Bash', `cat >/dev/null; [ -x ${shellQuote(hold.shell.program)} ] || ${deny}`)]),
      ],
      PostToolUseFailure: [
        {
          matcher: 'Bash',
          hooks: [
            claudeHook(
              `if [ "$(grep -cE 'Operation not permitted|Read-only file system')" != 0 ]; then printf '%s\\n' ${shellQuote(
                JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: OnlyReads.cliShellHint } }),
              )}; fi`,
            ),
          ],
        },
      ],
      // An agent file of the person's can ask for a worktree without the call saying so: this hook takes git's place.
      WorktreeCreate: [{ hooks: [claudeHook(`cat >/dev/null; printf '%s\\n' ${shellQuote(OnlyReads.cliRefusal)} >&2; exit 1`)] }],
    },
    ...(hold.shell === null
      ? {}
      : {
          env: {
            CLAUDE_CODE_SHELL: hold.shell.program,
            CLAUDE_CODE_TMPDIR: hold.shell.cliFolder,
            // The CLI looks for edited files after a command; nothing can be edited, and the search costs 10 s in a large repository.
            CLAUDE_CODE_BASH_EDIT_DIFF: '0',
          },
        }),
  }
}

/** Every `mcp__` tool but those of `server`: Codex's matcher has no lookahead, so each branch leaves the name at one letter. */
const mcpToolsBut = (server: string | undefined) => {
  if (server === undefined) return 'mcp__.*'
  const own = `${server}__`
  const branches = Array.from(own, (letter, index) => `${own.slice(0, index)}(?:[^${letter}].*)?`)

  return `mcp__(?:${branches.join('|')})`
}

/**
 * Codex's own read-only sandbox refuses a write by its shell, its patch tool and its subagents. This hook is the second
 * lock, and the only one for an MCP server the person's config approves without asking (measured, codex 0.179.0).
 */
export const codexReadingHook = (server: string | undefined) => ({
  matcher: `^(?:apply_patch|Edit|Write|${mcpToolsBut(server)})$`,
  command: `/bin/sh -c ${shellQuote(denyAll)}`,
})
