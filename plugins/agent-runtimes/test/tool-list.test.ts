import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { OnlyReads } from '@notrecode/runtime-contracts/only-reads'
import type { PresetToolPolicy } from '@notrecode/runtime-contracts/tool-policy'
import { Effect, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import {
  antigravityProtocol,
  claudeCodeProtocol,
  codexProtocol,
  copilotProtocol,
  McpGatewayServers,
  opencodeProtocol,
  piProtocol,
  vibeProtocol,
} from '../src/index.ts'
import { commandcodeProtocol } from '../src/protocol-commandcode.ts'
import { codexAppServerProtocol } from '../src/protocol-codex-app-server.ts'
import {
  cannotHoldAgentToolList,
  cannotHoldToolList,
  claudeToolListNames,
  heldToolList,
  toolListRefusal,
  toolListSignature,
  warmSessionSignature,
} from '../src/tool-list.ts'

const base = { prompt: 'hi', sessionId: null, fullAccess: true } as const
const gateway = McpGatewayServers.for({ home: '/h', host: { execPath: '/opt/notre/bin/notre', script: undefined }, shellHook: true })
const shell = { program: '/bin/sh', cliFolder: '/tmp/cli' }

const listOf = (policy: PresetToolPolicy, preset = 'held') => {
  const list = heldToolList({ id: preset, tools: policy })
  if (list === undefined) throw new Error(`preset ${preset} names no list`)
  return list
}

const Hook = Schema.Struct({
  command: Schema.String,
  args: Schema.Array(Schema.String),
  onFailure: Schema.optionalKey(Schema.String),
})
const Group = Schema.Struct({ matcher: Schema.optionalKey(Schema.String), hooks: Schema.Array(Hook) })
const Settings = Schema.fromJsonString(
  Schema.Struct({
    disableAllHooks: Schema.optionalKey(Schema.Boolean),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    hooks: Schema.Record(Schema.String, Schema.Array(Group)),
  }),
)

const settingsOf = (args: ReadonlyArray<string>) => {
  assert.strictEqual(args.filter(arg => arg === '--settings').length, 1, 'the CLI reads the last --settings only')
  return Schema.decodeUnknownSync(Settings)(args[args.indexOf('--settings') + 1])
}

const toolsOf = (args: ReadonlyArray<string>) => {
  assert.strictEqual(args.filter(arg => arg === '--tools').length, 1, 'the CLI takes one --tools list')
  return args[args.indexOf('--tools') + 1] ?? ''
}

/** Runs a hook line with the input Claude Code writes to it. */
const answered = (command: string, args: ReadonlyArray<string>, input: Schema.Json) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(command, args, { stdin: Stream.make(new TextEncoder().encode(JSON.stringify(input))), stdout: 'pipe', stderr: 'pipe' }),
    )
    return yield* Effect.all(
      {
        stdout: child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        exitCode: child.exitCode,
      },
      { concurrency: 'unbounded' },
    )
  }).pipe(Effect.scoped)

/** What the hooks say to a call: the shell guard's own hook needs a running server and is left out. */
const answers = (settings: typeof Settings.Type, call: { readonly tool_name: string; readonly tool_input: Schema.Json }) =>
  Effect.gen(function* () {
    const matching = (settings.hooks['PreToolUse'] ?? [])
      .filter(group => new RegExp(`^(?:${group.matcher ?? ''})`, 'u').test(call.tool_name))
      .flatMap(group => group.hooks)
      .filter(hook => hook.args[1] !== gateway.shellHookScript)

    return yield* Effect.forEach(matching, hook => answered(hook.command, hook.args, call))
  })

const deniedWith = (found: ReadonlyArray<{ readonly stdout: string }>, text: string) =>
  found.some(answer => answer.stdout.includes('"permissionDecision":"deny"') && answer.stdout.includes(text))

describe('the tool list of an agent preset on Claude Code', () => {
  it('maps operations to Claude Code’s built-in tools, sorted, with ToolSearch always kept and nobody built in to delegate', () => {
    assert.deepStrictEqual(claudeToolListNames({ allow: [], deny: [] }), ['ToolSearch'], 'an empty list leaves only ToolSearch')
    assert.deepStrictEqual(
      claudeToolListNames({
        allow: ['fs.read', 'fs.glob', 'fs.grep', 'fs.write', 'fs.edit', 'shell.run', 'web.fetch', 'web.search', 'questions.ask', 'todos.write'],
        deny: [],
      }),
      [
        'AskUserQuestion',
        'Bash',
        'BashOutput',
        'Edit',
        'Glob',
        'Grep',
        'KillShell',
        'NotebookEdit',
        'Read',
        'TaskCreate',
        'TaskGet',
        'TaskList',
        'TaskOutput',
        'TaskStop',
        'TaskUpdate',
        'TodoWrite',
        'ToolSearch',
        'WebFetch',
        'WebSearch',
        'Write',
      ],
    )
    const reads = claudeToolListNames({ allow: ['fs.read', 'fs.glob', 'fs.grep', 'agent.delegate', 'skills.list'], deny: [] })
    assert.deepStrictEqual(reads, ['Glob', 'Grep', 'Read', 'ToolSearch'])
    for (const tool of ['Agent', 'Task', 'Skill']) assert.notInclude(reads, tool)
  })

  it('denies by pattern, ignores an operation it has no tool for, and leaves out an operation that carries a call rule', () => {
    assert.deepStrictEqual(claudeToolListNames({ allow: ['fs.*', 'shell.run', 'some.unknown'], deny: ['shell.*'] }), [
      'Edit',
      'Glob',
      'Grep',
      'NotebookEdit',
      'Read',
      'ToolSearch',
      'Write',
    ])
    assert.deepStrictEqual(claudeToolListNames({ allow: ['unknown.operation'], deny: [] }), ['ToolSearch'])
    const ruled = claudeToolListNames({
      allow: ['fs.read', 'fs.grep', 'shell.run'],
      deny: [],
      rules: [
        { tool: 'fs.read', match: '', reason: 'no', grant: 'ask' },
        { tool: 'shell.*', match: 'rm', reason: 'no', grant: 'ask' },
      ],
    })
    assert.deepStrictEqual(ruled, ['Grep', 'ToolSearch'], 'a rule sends that operation through NOTREcode’s MCP server')
    assert.deepStrictEqual(claudeToolListNames({ allow: null, deny: ['fs.write', 'fs.edit'] }), [
      'AskUserQuestion',
      'Bash',
      'BashOutput',
      'Glob',
      'Grep',
      'KillShell',
      'Read',
      'TaskCreate',
      'TaskGet',
      'TaskList',
      'TaskOutput',
      'TaskStop',
      'TaskUpdate',
      'TodoWrite',
      'ToolSearch',
      'WebFetch',
      'WebSearch',
    ])
  })

  it('passes the list to the CLI as one --tools and one --settings, and changes nothing without a list', () => {
    const withList = claudeCodeProtocol.args({ ...base, mcpGateway: gateway, toolList: listOf({ allow: ['fs.read', 'fs.glob'], deny: [] }) })
    assert.strictEqual(toolsOf(withList), 'Glob,Read,ToolSearch')
    const settings = settingsOf(withList)
    assert.strictEqual(settings.disableAllHooks, false)
    assert.isTrue(settings.hooks['PreToolUse']?.every(group => group.hooks.every(hook => hook.onFailure === 'block')))

    const free = claudeCodeProtocol.args({ ...base, mcpGateway: gateway })
    assert.deepStrictEqual(claudeCodeProtocol.args({ ...base, mcpGateway: gateway, toolList: null }), free)
    assert.deepStrictEqual(claudeCodeProtocol.args({ ...base, mcpGateway: gateway, toolList: undefined }), free)
    assert.notInclude(free, '--tools')

    const isolated = claudeCodeProtocol.args({ ...base, isolation: 'no-tools', mcpGateway: gateway, toolList: listOf({ allow: ['fs.read'], deny: [] }) })
    assert.strictEqual(toolsOf(isolated), '', 'an isolated turn without tools has nothing to hold')
    assert.deepStrictEqual(isolated, claudeCodeProtocol.args({ ...base, isolation: 'no-tools', mcpGateway: gateway }))
  })

  it('keeps a warm session key stable for the same list and changes it with the preset or the list', () => {
    const one = listOf({ allow: ['fs.read', 'fs.glob'], deny: [] }, 'reviewer')
    const same = listOf({ allow: ['fs.glob', 'fs.read'], deny: [] }, 'reviewer')
    const narrowed = listOf({ allow: ['fs.read'], deny: [] }, 'reviewer')
    const otherPreset = listOf({ allow: ['fs.read', 'fs.glob'], deny: [] }, 'planner')
    assert.strictEqual(toolListSignature(one), toolListSignature(same))
    assert.notStrictEqual(toolListSignature(one), toolListSignature(narrowed))
    assert.notStrictEqual(toolListSignature(one), toolListSignature(otherPreset))
  })

  it('covers the agent preset its gateway carries too, and records nothing for a turn with no preset', () => {
    assert.isUndefined(warmSessionSignature({}))
    assert.isUndefined(warmSessionSignature({ toolList: undefined, agentPreset: undefined }))
    const rulesExecutor = warmSessionSignature({ agentPreset: 'executor' })
    const rulesDesigner = warmSessionSignature({ agentPreset: 'designer' })
    assert.isDefined(rulesExecutor)
    assert.notStrictEqual(rulesExecutor, rulesDesigner, 'moving between two rules-only presets changes the signature')
    assert.notStrictEqual(rulesExecutor, undefined)
    const listed = listOf({ allow: ['fs.read'], deny: [] }, 'reviewer')
    assert.notStrictEqual(
      warmSessionSignature({ toolList: listed, agentPreset: 'executor' }),
      warmSessionSignature({ toolList: listed, agentPreset: 'designer' }),
    )
    assert.notStrictEqual(warmSessionSignature({ toolList: listed }), warmSessionSignature({}))
  })

  it.effect('refuses every tool outside the list, ours excepted, and lets a listed one pass', () =>
    Effect.gen(function* () {
      const settings = settingsOf(claudeCodeProtocol.args({ ...base, mcpGateway: gateway, toolList: listOf({ allow: ['fs.read', 'fs.glob'], deny: [] }) }))
      const refusal = toolListRefusal('held')
      for (const tool_name of ['Bash', 'Write', 'Edit', 'Agent', 'Task', 'Skill', 'TotallyUnknownTool', 'mcp__other__fs_read', 'mcp__notrecode2__fs_read']) {
        const found = yield* answers(settings, { tool_name, tool_input: {} })
        assert.isTrue(deniedWith(found, refusal), tool_name)
      }
      for (const tool_name of ['Read', 'Glob', 'ToolSearch', 'mcp__notrecode__fs_read'])
        assert.isFalse(deniedWith(yield* answers(settings, { tool_name, tool_input: {} }), refusal), tool_name)
      assert.include(refusal, 'leaves this tool out')
      assert.include(refusal, 'was not run')
      assert.include(refusal, 'helper')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('combines with the reading hold and the shell guard in the one --settings, and a call must pass both', () =>
    Effect.gen(function* () {
      const list = listOf({ allow: ['fs.read', 'fs.write'], deny: [] })
      const args = claudeCodeProtocol.args({
        ...base,
        mcpGateway: gateway,
        onlyReads: { shell },
        toolList: list,
      })
      assert.strictEqual(args.filter(arg => arg === '--settings').length, 1)
      assert.strictEqual(toolsOf(args), 'Read,ToolSearch,Write')
      const settings = settingsOf(args)
      const guardGroups = settingsOf(claudeCodeProtocol.args({ ...base, mcpGateway: gateway })).hooks
      for (const event of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'])
        for (const group of guardGroups[event] ?? []) assert.deepInclude(settings.hooks[event] ?? [], group)
      assert.strictEqual(settings.env?.['CLAUDE_CODE_SHELL'], shell.program)
      const refusal = toolListRefusal('held')
      const call = (tool_name: string) => answers(settings, { tool_name, tool_input: { command: 'ls' } })
      assert.isTrue(deniedWith(yield* call('Bash'), refusal), 'the tool list refuses Bash although reading would allow it')
      const write = yield* call('Write')
      assert.isTrue(deniedWith(write, OnlyReads.cliRefusal), 'the reading hold refuses Write although the list allows it')
      assert.isFalse(deniedWith(yield* call('Read'), refusal))
      assert.isFalse(deniedWith(yield* call('Read'), OnlyReads.cliRefusal))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('a CLI or machine that cannot hold a tool list', () => {
  const turn = { threadId: 'lead', preset: 'reviewer', local: true, gateway: true, isolation: undefined }

  it('lets Claude Code on this machine with the gateway start', () => {
    assert.isUndefined(cannotHoldToolList({ ...turn, protocol: claudeCodeProtocol }))
  })

  it('refuses every built-in protocol but Claude Code, naming the preset and the turn', () => {
    for (const protocol of [
      codexProtocol,
      codexAppServerProtocol,
      opencodeProtocol,
      copilotProtocol,
      vibeProtocol,
      piProtocol,
      antigravityProtocol,
      commandcodeProtocol,
    ]) {
      const refused = cannotHoldToolList({ ...turn, protocol })
      assert.isDefined(refused, protocol.id)
      assert.include(refused?.message ?? '', 'preset reviewer')
      assert.include(refused?.message ?? '', `${protocol.id} cannot be kept to its tool list`)
      assert.include(refused?.message ?? '', 'turn was not started')
      assert.include(refused?.hint ?? '', 'Claude Code')
      assert.include(refused?.hint ?? '', 'notre presets set none lead')
    }
    const thirdParty = cannotHoldToolList({ ...turn, protocol: { id: 'thirdparty' } })
    assert.include(thirdParty?.message ?? '', 'thirdparty cannot be kept to its tool list')
  })

  it('refuses a saved agent of another CLI on Claude Code, naming the agent and where it runs', () => {
    const refused = cannotHoldAgentToolList({
      threadId: 'lead',
      agent: 'codex-agent',
      harness: 'codex',
      preset: 'reviewer',
      protocol: claudeCodeProtocol,
    })
    assert.include(refused?.message ?? '', 'preset reviewer')
    assert.include(refused?.message ?? '', 'the agent codex-agent runs on codex, not on claude-code')
    assert.include(refused?.message ?? '', 'so the turn was not started')
    assert.include(refused?.hint ?? '', 'Pick another agent in the composer, or run this one on codex.')
    assert.include(refused?.hint ?? '', 'notre presets set none lead')
    assert.isUndefined(cannotHoldAgentToolList({ threadId: 'lead', agent: 'own', harness: 'claude-code', preset: 'reviewer', protocol: claudeCodeProtocol }))
    const cannotKeep = cannotHoldAgentToolList({
      threadId: 'lead',
      agent: 'claude-agent',
      harness: 'claude-code',
      preset: 'reviewer',
      protocol: codexProtocol,
    })
    assert.include(cannotKeep?.message ?? '', 'codex cannot be kept to its tool list')
    assert.include(cannotKeep?.hint ?? '', 'Pick a Claude Code or API model for this thread.')
  })

  it('refuses a turn on another machine, one without a gateway, and leaves an isolated turn without tools alone', () => {
    const remote = cannotHoldToolList({ ...turn, protocol: claudeCodeProtocol, local: false })
    assert.include(remote?.message ?? '', 'another machine')
    assert.include(remote?.hint ?? '', 'notre presets set none lead')
    const noGateway = cannotHoldToolList({ ...turn, protocol: claudeCodeProtocol, gateway: false })
    assert.include(noGateway?.message ?? '', 'without an MCP gateway')
    assert.include(noGateway?.hint ?? '', 'agent-runtimes.mcpGateway')
    assert.isUndefined(cannotHoldToolList({ ...turn, protocol: codexProtocol, isolation: 'no-tools' }))
    const isolated = cannotHoldToolList({ ...turn, protocol: claudeCodeProtocol, isolation: 'workspace' })
    assert.include(isolated?.message ?? '', 'isolated turn has no MCP gateway')
    assert.include(isolated?.hint ?? '', 'Drop `isolation` from this turn')
    assert.notInclude(isolated?.hint ?? '', 'Turn the MCP gateway on')
  })
})

describe('the MCP gateway carries the agent preset of the turn', () => {
  it('adds NOTRE_PRESET_ID only when the profile names a preset', () => {
    const plain = McpGatewayServers.forTurn(gateway, { threadId: 't1', agent: 'claude-code' })
    assert.isFalse('NOTRE_PRESET_ID' in plain.env)
    assert.strictEqual(plain.env['NOTRE_AGENT_ID'], 'agent:claude-code')
    const withPreset = McpGatewayServers.forTurn(gateway, { threadId: 't1', agent: 'claude-code', preset: 'reviewer' })
    assert.strictEqual(withPreset.env['NOTRE_PRESET_ID'], 'reviewer')
    assert.strictEqual(McpGatewayServers.forTurn(gateway, { threadId: 't1', agent: 'claude-code', preset: undefined }).env['NOTRE_PRESET_ID'], undefined)
  })

  it('puts preset beside agent in the forwarded claim, and leaves it out when absent', () => {
    const served = JSON.stringify({ url: 'http://127.0.0.1:4000', password: 'pw' })
    const over = { ...McpGatewayServers.for({ home: '/h', host: { execPath: '/opt/notre/bin/notre', script: undefined }, overHttp: true }) }
    const withPreset = McpGatewayServers.reach(over, { served, project: '/p', threadId: 't1', agent: 'claude-code', preset: 'reviewer' })
    assert.include(withPreset.http?.headersHelper ?? '', encodeURIComponent('"preset":"reviewer"'))
    const plain = McpGatewayServers.reach(over, { served, project: '/p', threadId: 't1', agent: 'claude-code' })
    assert.notInclude(plain.http?.headersHelper ?? '', encodeURIComponent('"preset"'))
  })
})
