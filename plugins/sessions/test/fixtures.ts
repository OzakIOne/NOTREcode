import { Host } from '@notrecode/host'
import { InstallationDirectories } from '@notrecode/runtime-contracts/installation-directories'
import { Effect, FileSystem, Path } from 'effect'

const lines = (...records: ReadonlyArray<unknown>) => `${records.map(record => JSON.stringify(record)).join('\n')}\n`

/** A Claude Code transcript as `claude` 2.x writes it: summary/title lines, string and part content, tool results. */
export const claudeTranscript = lines(
  { type: 'summary', summary: 'Fix the flaky login test', leafUuid: 'u3' },
  { type: 'file-history-snapshot', messageId: 'x', snapshot: {} },
  {
    type: 'user',
    sessionId: 'claude-1',
    cwd: '/work/app',
    timestamp: '2026-11-20T10:00:00.000Z',
    message: { role: 'user', content: 'The login test is flaky on CI, find out why' },
  },
  {
    type: 'assistant',
    sessionId: 'claude-1',
    timestamp: '2026-11-20T10:00:05.000Z',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'hidden' },
        { type: 'text', text: 'The login test races the session cookie; I will read the test.' },
        { type: 'tool_use', id: 't1', name: 'Read', input: { path: 'login.test.ts' } },
      ],
    },
  },
  {
    type: 'user',
    sessionId: 'claude-1',
    timestamp: '2026-11-20T10:00:06.000Z',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't1', content: 'await login(); expect(cookie) // token=sk-ant-abcdefghijklmnopqrstuvwxyz0123' }],
    },
  },
  { type: 'custom-title', customTitle: 'Flaky login', sessionId: 'claude-1' },
)

/**
 * A Claude Code subagent side chain as `claude` 2.x writes it under `<session>/subagents/agent-*.jsonl`: the same
 * `sessionId` as the parent session, its own turns. Its id is the parent's, which is why it must never become a row.
 */
export const claudeSubagentTranscript = lines(
  {
    type: 'user',
    sessionId: 'claude-1',
    cwd: '/work/app',
    timestamp: '2026-11-20T10:00:07.000Z',
    message: { role: 'user', content: 'sidechain research: which cookie library' },
  },
  {
    type: 'assistant',
    sessionId: 'claude-1',
    timestamp: '2026-11-20T10:00:09.000Z',
    message: { role: 'assistant', content: [{ type: 'text', text: 'sidechain answer: the cookie library' }] },
  },
)

/** A Codex rollout: session_meta, the environment context it replays, a user and an assistant message, a tool output. */
export const codexRollout = lines(
  { timestamp: '2026-11-21T09:00:00.000Z', type: 'session_meta', payload: { id: 'codex-1', cwd: '/work/api', timestamp: '2026-11-21T09:00:00.000Z' } },
  {
    timestamp: '2026-11-21T09:00:01.000Z',
    type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] },
  },
  {
    timestamp: '2026-11-21T09:00:02.000Z',
    type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add rate limiting to the login endpoint' }] },
  },
  { timestamp: '2026-11-21T09:00:03.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'Add rate limiting to the login endpoint' } },
  {
    timestamp: '2026-11-21T09:00:03.500Z',
    type: 'response_item',
    payload: { type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"command":["rg","login"]}' },
  },
  { timestamp: '2026-11-21T09:00:04.000Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'routes/login.ts' } },
  {
    timestamp: '2026-11-21T09:00:05.000Z',
    type: 'response_item',
    payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Added a token bucket to the endpoint.' }] },
  },
)

/** A pi session: a session header, a user message, an assistant tool call, its result, the answer. */
export const piSession = lines(
  { type: 'session', version: 3, id: 'pi-1', timestamp: '2026-11-22T08:00:00.000Z', cwd: '/work/docs' },
  { type: 'model_change', id: 'a', parentId: null, timestamp: '2026-11-22T08:00:00.000Z', provider: 'anthropic', modelId: 'claude' },
  {
    type: 'message',
    id: 'b',
    parentId: 'a',
    timestamp: '2026-11-22T08:00:01.000Z',
    message: { role: 'user', content: [{ type: 'text', text: 'Rewrite the deployment guide' }] },
  },
  {
    type: 'message',
    id: 'c',
    parentId: 'b',
    timestamp: '2026-11-22T08:00:02.000Z',
    message: { role: 'assistant', content: [{ type: 'toolCall', id: 'k', name: 'read', arguments: { path: 'deploy.md' } }] },
  },
  {
    type: 'message',
    id: 'd',
    parentId: 'c',
    timestamp: '2026-11-22T08:00:03.000Z',
    message: { role: 'toolResult', toolCallId: 'k', toolName: 'read', content: [{ type: 'text', text: '# Deploy' }], isError: false },
  },
  {
    type: 'message',
    id: 'e',
    parentId: 'd',
    timestamp: '2026-11-22T08:00:04.000Z',
    message: { role: 'assistant', content: [{ type: 'text', text: 'The guide now covers rollbacks.' }] },
  },
)

/**
 * A DSH session's projection cache (`~/.dsh/storages/session_projcache/sessions/session-<id>.json`): an identity with
 * the folder and creation time, then one row per projection; the turn outline holds each turn's prompt and answer.
 */
export const dshSession = JSON.stringify({
  version: 1,
  record: {
    identity: { formatVersion: 1, createdAt: 1_764_000_000_000, cwd: '/work/harness', isSeeded: false, inheritedEventCount: 0 },
    rows: {
      title: { ver: 1, seq: 9, val: 'Name who stopped the run' },
      workingDirectory: { ver: 1, seq: 2, val: '/work/harness-moved' },
      sessionStats: { ver: 1, seq: 9, val: { turns: 2, steps: 5 } },
      turnOutline: {
        ver: 1,
        seq: 9,
        val: {
          turns: [
            { turn: 1, seq: 3, prompt: 'The stop notice says you stopped it', response: 'The notice reads the stopper from the run record now.' },
            { turn: 2, seq: 7, prompt: 'Also from the terminal', response: '' },
          ],
          draft: '',
        },
      },
      timeContext: { ver: 1, seq: 9, val: { lastMessageTime: 1_764_000_600_000, lastInjectionTime: 0 } },
    },
  },
})

const opencodeFiles = {
  'session/proj1/ses_1.json': {
    id: 'ses_1',
    title: 'Migrate the login form',
    directory: '/work/web',
    time: { created: 1_763_800_000_000, updated: 1_763_800_100_000 },
  },
  'message/ses_1/msg_1.json': { id: 'msg_1', sessionID: 'ses_1', role: 'user', time: { created: 1_763_800_000_000 } },
  'message/ses_1/msg_2.json': { id: 'msg_2', sessionID: 'ses_1', role: 'assistant', time: { created: 1_763_800_050_000 } },
  'part/msg_1/prt_1.json': { id: 'prt_1', type: 'text', text: 'Move the login form to the new component library' },
  'part/msg_2/prt_1.json': {
    id: 'prt_1',
    type: 'tool',
    tool: 'bash',
    callID: 'call_1',
    state: { status: 'completed', input: { command: 'ls' }, output: 'ok: 3 files' },
  },
  'part/msg_2/prt_2.json': { id: 'prt_2', type: 'text', text: 'Done: the form uses the library button.' },
}

/**
 * Writes every fixture under a fake user home, as each tool lays its files out; returns the paths tests change. Each home
 * comes from the same resolver the plugin reads with, so the fixture and the reading agree on the OS this test runs on
 * (OpenCode's data directory is not `~/.local/share` on macOS or Windows).
 */
export const writeFixtureHome = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const homes = InstallationDirectories.harnessesOf({ env: { HOME: home }, platform: (yield* Host).platform, path })
    const claude = path.join(homes.claude ?? home, 'projects', '-work-app', 'claude-1.jsonl')
    const codex = path.join(homes.codex ?? home, 'sessions', '2026', '11', '21', 'rollout-2026-11-21T09-00-00-codex-1.jsonl')
    const pi = path.join(homes.pi ?? home, 'agent', 'sessions', '--work-docs--', '2026-11-22T08-00-00-000Z_pi-1.jsonl')
    const dsh = path.join(homes.dsh ?? home, 'storages', 'session_projcache', 'sessions', 'session-dsh-1.json')
    const storage = path.join(homes.opencode ?? home, 'storage')
    const write = (file: string, content: string) =>
      Effect.andThen(fs.makeDirectory(path.dirname(file), { recursive: true }), fs.writeFileString(file, content))
    yield* write(claude, claudeTranscript)
    yield* write(codex, codexRollout)
    yield* write(path.join(homes.codex ?? home, 'sessions', '2026', '11', '21', 'rollout-2026-11-21T08-00-00-old.jsonl.zst'), 'compressed')
    yield* write(pi, piSession)
    yield* write(dsh, dshSession)
    // Another DSH storage keeps per-session records that are not conversations: never read.
    yield* write(path.join(homes.dsh ?? home, 'storages', 'thread_attention', 'sessions', 'session-dsh-1.json'), JSON.stringify({ version: 1, record: {} }))
    yield* Effect.forEach(Object.entries(opencodeFiles), ([file, content]) => write(path.join(storage, file), JSON.stringify(content)), { discard: true })
    return { claude, codex, pi, dsh, opencode: path.join(storage, 'session', 'proj1', 'ses_1.json') }
  })

/**
 * One minimal Claude Code session with an explicit modification time: tests that need many sessions order them by it
 * instead of racing the filesystem clock.
 */
export const writeClaudeSession = (input: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly projectDir: string
  readonly id: string
  readonly said: string
  readonly mtime: number
}) =>
  Effect.gen(function* () {
    const file = input.path.join(input.projectDir, `${input.id}.jsonl`)
    yield* input.fs.makeDirectory(input.path.dirname(file), { recursive: true })
    yield* input.fs.writeFileString(
      file,
      lines({
        type: 'user',
        sessionId: input.id,
        cwd: '/work/extra',
        timestamp: new Date(input.mtime).toISOString(),
        message: { role: 'user', content: input.said },
      }),
    )
    yield* input.fs.utimes(file, new Date(input.mtime), new Date(input.mtime))
    return file
  })
