import { assert, describe, it } from '@effect/vitest'
import type { ExternalEvent } from '@notrecode/agent-runtime-contracts/events'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Schema } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { protocolCases } from '@notrecode/agent-runtime-contracts/testing'
import { acpProtocol, geminiProtocol } from '../src/client.ts'
import { acpBuiltin } from '../src/builtin.ts'
import { runExternalProcess } from '@notrecode/agent-runtimes/process'

const frame = (value: Readonly<Record<string, Schema.Json>>) => JSON.stringify({ jsonrpc: '2.0', ...value })
const ready = frame({ id: 'initialize', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
const turn = (sessionId: string | null) => geminiProtocol.stdioTurn({ sessionId, cwd: '/work', prompt: 'hello' })
const chunk = (sessionId: string) =>
  frame({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } } } })

// The agent waits for each answer, then exits on EOF. Neither the message nor an approval belongs in argv.
const stdio = String.raw`
const send = body => console.log(JSON.stringify({jsonrpc:'2.0',...body}))
const onLine = receive => {
  let buffer = ''
  process.stdin.setEncoding('utf8').on('data', chunk => {
    const lines = (buffer + chunk).split('\n')
    buffer = lines.pop()
    for (const line of lines) receive(line)
  })
}
`
const agent = `${stdio}
if(process.argv.slice(1).join(' ') !== '--acp --model gemini-test') throw Error('unexpected CLI arguments')

const update = data => send({method:'session/update',params:{sessionId:'s',update:data}})
onLine(line=>{
  const {id,method,params,result} = JSON.parse(line)
  if(method==='initialize') return send({id,result:{protocolVersion:1}})
  if(method==='session/new'){
    if(params.cwd !== process.cwd()) throw Error('wrong workspace')
    return send({id,result:{sessionId:'s'}})
  }
  if(method==='session/prompt'){
    if(params.sessionId!=='s' || params.prompt[0].type!=='text' || params.prompt[0].text!=='hello') throw Error('wrong prompt')
    update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'checking'}})
    const toolCall = {toolCallId:'c',title:'Write',rawInput:{path:'a'}}
    update({sessionUpdate:'tool_call',...toolCall})
    return send({id:42,method:'session/request_permission',params:{sessionId:'s',toolCall,options:[
      {kind:'allow_always',optionId:'all'}, {kind:'allow_once',optionId:'once'}, {kind:'reject_once',optionId:'no'}
    ]}})
  }
  if(id!==42 || result.outcome.outcome!=='selected') throw Error('missing permission response')
  update({sessionUpdate:'tool_call_update',toolCallId:'c',status:'completed',rawOutput:result.outcome.optionId})
  update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}})
  send({id:'prompt',result:{stopReason:'end_turn'}})
})
`

describe('ACP stdio client', () => {
  it('uses the same session contract for Gemini and a provider with its own launch arguments', () => {
    const other = acpProtocol({ id: 'editor-agent', binary: 'editor-agent', args: () => ['serve'], defaultModel: 'auto' })
    for (const protocol of [geminiProtocol, other]) {
      for (const check of protocolCases) assert.isTrue(check.verify(protocol).ok, check.name)
    }
    assert.deepStrictEqual(other.args({ prompt: 'hello', sessionId: null, fullAccess: false }), ['serve'])
    assert.strictEqual(other.stdin(), geminiProtocol.stdin())
  })

  it('loads the thread session without posting its replay or a foreign session', () => {
    const read = turn('old')
    assert.deepStrictEqual(JSON.parse(read(ready).reply ?? '{}').params, { sessionId: 'old', cwd: '/work', mcpServers: [] })
    assert.isUndefined(read(chunk('old')).events)
    assert.strictEqual(JSON.parse(read(frame({ id: 'open', result: null })).reply ?? '{}').params.sessionId, 'old')
    assert.deepStrictEqual(read(chunk('other')).events, [])
    assert.deepStrictEqual(read(chunk('old')).events, [{ _tag: 'Text', text: 'hello' }])
  })
  it('reports negotiation errors and unsuccessful stops without silently starting a new session', () => {
    assert.isTrue(turn('old')(frame({ id: 'initialize', result: { protocolVersion: 1 } })).done)
    const read = turn(null)
    read(ready)
    assert.deepStrictEqual(read(frame({ id: 'open', error: { code: -32000, message: 'Sign in' } })).events, [{ _tag: 'Failure', message: 'ACP open: Sign in' }])
    const another = turn(null)
    another(ready)
    another(frame({ id: 'open', result: { sessionId: 's' } }))
    assert.deepStrictEqual(another(frame({ id: 'prompt', result: { stopReason: 'cancelled' } })).events, [
      { _tag: 'Failure', message: 'ACP stopped: cancelled' },
    ])
  })
  it('never promotes a single approval to a permanent grant', () => {
    const read = turn(null)
    read(ready)
    read(frame({ id: 'open', result: { sessionId: 's' } }))
    const ask = read(
      frame({
        id: 'ask',
        method: 'session/request_permission',
        params: { sessionId: 's', toolCall: { toolCallId: 'c' }, options: [{ kind: 'allow_always', optionId: 'all' }] },
      }),
    ).permission
    assert.isDefined(ask)
    if (ask !== undefined) assert.deepStrictEqual(JSON.parse(ask.answer(ask.ask, { behavior: 'allow' })).result, { outcome: { outcome: 'cancelled' } })
  })
  it('only registers Gemini when the plugin setting is on', async () => {
    const load = async (value: Schema.Json) => (await acpBuiltin.load(Schema.decodeUnknownSync(acpBuiltin.config)(value))).map(plugin => plugin.id)
    assert.deepStrictEqual(await load({}), ['acp'])
    assert.deepStrictEqual(await load({ gemini: true }), ['acp', 'agent-runtimes-gemini'])
  })
  for (const allow of [true, false]) {
    it.live(
      'streams events and ' + (allow ? 'allows' : 'refuses') + ' one call',
      () =>
        Effect.gen(function* () {
          const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()
          const seen: ExternalEvent[] = []
          const ran = yield* runExternalProcess(yield* ChildProcessSpawner.ChildProcessSpawner, {
            binary: 'node',
            extraArgs: ['-e', agent, '--'],
            cwd,
            environment: {},
            protocol: geminiProtocol,
            prompt: 'hello',
            sessionId: null,
            model: 'gemini-test',
            exportDir: null,
            approvalMode: 'ask',
            askPermission: allow ? request => Effect.succeed(request.callId === 'c' && request.tool === 'Write') : undefined,
            register: () => {},
            unregister: () => {},
            onEvents: events =>
              Effect.sync(() => {
                seen.push(...events)
              }),
          })
          assert.strictEqual(ran.exitCode, 0, ran.stderr)
          assert.deepStrictEqual(seen, [
            { _tag: 'Session', sessionId: 's' },
            { _tag: 'Reasoning', text: 'checking' },
            { _tag: 'ToolCall', callId: 'c', tool: 'Write', input: { path: 'a' } },
            { _tag: 'ToolResult', callId: 'c', output: allow ? 'once' : 'no', isError: false },
            { _tag: 'Text', text: 'done' },
          ])
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      20000,
    )
  }
})
