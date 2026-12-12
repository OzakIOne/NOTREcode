import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { buildCli, installation, jjEnvironment, jjRepository, maoOk, platform } from './support/installation.ts'

const Context = Schema.Struct({
  system: Schema.String,
  estimatedTokens: Schema.Number,
  memory: Schema.NullOr(Schema.Struct({ notes: Schema.Number, bytes: Schema.Number, truncated: Schema.Boolean })),
  messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown })),
  tools: Schema.Array(Schema.Struct({ name: Schema.String })),
})
const decodeContext = Schema.decodeUnknownEffect(Schema.fromJsonString(Context))

/** A user message long enough (~5000 estimated tokens) that the third one pushes the prompt past the configured window. */
const long = (label: string) => `${label} ${'x'.repeat(20_000)}`

describe('criterion 2: an agent runs end to end (loop, tools, compaction, JJ workspace isolation, memory)', () => {
  it.live(
    '`mao chat` on a JJ repository: the turn edits a file inside its own workspace, the memory digest is in its prompt, and a long thread compacts',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const cli = yield* buildCli
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-acceptance-jj-' })
        const project = path.join(scratch, 'project')
        yield* jjRepository(project, { 'notes.txt': 'hello\n' })
        const where = yield* installation({ project })
        const script = path.join(where.root, 'turns.json')
        /** `NOTRECODE_SCRIPTED_MODEL`: the scripted provider replays these turns through the real models path, in call order. */
        const chat = (turns: Schema.Json, args: ReadonlyArray<string>) =>
          Effect.andThen(
            where.writeText(script, JSON.stringify(turns)),
            maoOk(cli, where, ['chat', ...args], { ...jjEnvironment, NOTRECODE_SCRIPTED_MODEL: script }),
          )

        // Memory: a note saved from the CLI is filed for this project and reaches the next prompt as the digest.
        yield* maoOk(cli, where, ['memory', 'note', 'Deploys go to the Hetzner VPS, never to staging'])

        // Loop + tools + workspace isolation: read, edit (parks for approval; --yes approves), answer.
        const edited = yield* chat(
          [
            { text: ['Reading notes.'], toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }] },
            { toolCalls: [{ name: 'fs_edit', params: { path: 'notes.txt', edits: [{ old: 'hello', new: 'goodbye' }] } }] },
            { text: ['Changed hello to goodbye.'] },
          ],
          ['new', 'Replace hello with goodbye in notes.txt', '--yes', '--workspace'],
        )
        assert.include(edited.stdout, 'Changed hello to goodbye.', 'assistant text streams to stdout')
        assert.include(edited.stderr, '[tool fs.read]')
        assert.include(edited.stderr, '[tool fs.edit]')
        assert.include(edited.stderr, '[approval needed:', 'fs.edit parked the durable run for approval')
        assert.match(edited.stderr, /run [0-9a-f-]+: completed/)
        const workspace = /^workspace (.+)$/m.exec(edited.stderr)?.[1] ?? ''
        assert.notStrictEqual(workspace, '', edited.stderr)
        assert.notStrictEqual(workspace, project)
        assert.strictEqual(yield* fs.readFileString(path.join(workspace, 'notes.txt')), 'goodbye\n', 'the edit landed in the thread workspace')
        assert.strictEqual(yield* fs.readFileString(path.join(project, 'notes.txt')), 'hello\n', 'the project working copy is untouched')
        const threadId = (yield* maoOk(cli, where, ['threads', 'list'])).stdout.split('\t')[0] ?? ''
        const workspaces = yield* maoOk(cli, where, ['workspaces', 'list'])
        assert.include(workspaces.stdout, `${threadId}\tmain\t${workspace}`)

        const contextOf = (thread: string) =>
          Effect.flatMap(maoOk(cli, where, ['op', 'run', 'agent.context', JSON.stringify({ threadId: thread })], { NOTRECODE_SCRIPTED_MODEL: script }), ran =>
            decodeContext(ran.stdout.trim()),
          )
        const context = yield* contextOf(threadId)
        assert.include(context.system, 'Deploys go to the Hetzner VPS, never to staging', 'the memory digest is part of the system prompt')
        assert.strictEqual(context.memory?.notes, 1)
        assert.includeMembers(
          context.tools.map(tool => tool.name),
          ['fs_read', 'fs_edit', 'memory_note', 'memory_search', 'workspaces_integrate'],
        )

        // Compaction: three long user turns on one thread; the third crosses the threshold and summarizes the first.
        // The threshold sits 12 500 tokens above this short thread's prompt (system prompt, tool specs, the turn above):
        // two long turns stay under it, a third crosses it, and the floor a summary keeps (the prompt plus the two kept
        // turns) stays under it, so context.compact does not refuse (0f30680ee). A fixed window broke once the system
        // prompt and tool specs grew past 6 000 tokens.
        const threshold = 0.8
        const contextWindow = Math.ceil((context.estimatedTokens + 12_500) / threshold)
        yield* where.writeConfig({ plugins: { builtin: { 'agent-loop': { config: { compaction: { contextWindow, threshold } } } } } })
        yield* chat([{ text: ['first ok'] }], ['new', long('first')])
        const longThread = (yield* maoOk(cli, where, ['threads', 'list'])).stdout.split('\t')[0] ?? ''
        yield* chat([{ text: ['second ok'] }], [longThread, long('second')])
        const before = yield* contextOf(longThread)
        // The summary call is the first model call of the third turn; the answer is the second.
        yield* chat([{ text: ['Summary: the user sent two long inputs.'] }, { text: ['third ok'] }], [longThread, long('third')])
        const shown = yield* maoOk(cli, where, ['threads', 'show', longThread])
        assert.include(shown.stdout, '[agent.compaction]', 'a compaction marker message was written; stored messages are unchanged')
        assert.include(shown.stdout, 'first xxxx', 'the summarized message is still stored')
        const after = yield* contextOf(longThread)
        const prompt = JSON.stringify(after.messages)
        assert.include(prompt, 'Summary: the user sent two long inputs.', 'the prompt carries the summary')
        assert.notInclude(prompt, 'first xxxx', 'the summarized turn left the prompt')
        assert.include(prompt, 'third xxxx', 'recent turns stay verbatim')
        assert.isBelow(after.estimatedTokens, before.estimatedTokens + 5_000, 'the third turn fit after compaction')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Bundling (~1.5 s) plus 11 CLI processes, three of them agent turns and one a JJ workspace creation.
    60_000,
  )
})
