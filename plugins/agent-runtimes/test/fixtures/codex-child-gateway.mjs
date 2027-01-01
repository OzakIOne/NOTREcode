// Script the app-server side of the recorded native spawn (codex-app-server/real-spawn.ndjson).
// Only the spawned process opens the real scratch gateway. No model or Codex binary runs.
const { spawn } = process.getBuiltinModule('child_process')
const { createInterface } = process.getBuiltinModule('readline')
const fs = process.getBuiltinModule('fs')
const send = (stream, message) => stream.write(JSON.stringify(message) + '\n')
const lines = input => createInterface({ input, crlfDelay: Infinity })
const parent = 'rig5-parent'
const turnId = 'rig5-turn'
const write = message => send(process.stdout, message)
const notify = (method, params) => write({ method, params })

if (process.argv[2] === 'worker') {
  const input = lines(process.stdin)[Symbol.asyncIterator]()
  const config = JSON.parse((await input.next()).value)
  // NOTREcode names its own entry `notrecode_<random>` at each thread opening (CodexOwnServer.openingName).
  const names = Object.keys(config).flatMap(key => /^mcp_servers\.(notrecode_\w+)\.command$/u.exec(key)?.[1] ?? [])
  if (names.length !== 1) throw new Error('expected one own gateway entry, got ' + JSON.stringify(Object.keys(config)))
  const serverName = names[0]
  const server = 'mcp_servers.' + serverName + '.'
  if (config[server + 'default_tools_approval_mode'] !== 'approve') throw new Error('own gateway not trusted')
  const gateway = spawn(config[server + 'command'], config[server + 'args'], {
    env: { ...process.env, ...config[server + 'env'] },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const rpc = message => send(gateway.stdin, { jsonrpc: '2.0', ...message })
  process.stdin.once('end', () => gateway.stdin.end())
  const threadId = 'child-' + process.pid
  const title = 'RIG5 write ' + threadId
  rpc({
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: { elicitation: {} }, clientInfo: { name: 'codex', version: '0' } },
  })
  let forms = 0
  let writes = 0
  let action
  for await (const line of lines(gateway.stdout)) {
    const reply = JSON.parse(line)
    if (reply.method === 'elicitation/create') {
      forms++
      const params = { ...reply.params, mode: 'form', serverName, threadId, turnId: 'child-turn' }
      write({ id: 'child-form-' + forms, method: 'mcpServer/elicitation/request', params })
      const answer = JSON.parse((await input.next()).value)
      action = answer.result?.action
      rpc({ id: reply.id, result: answer.result })
    } else if (!reply.method && reply.id === 1) {
      rpc({ method: 'notifications/initialized' })
      writes++
      rpc({ id: 2, method: 'tools/call', params: { name: 'threads.create', arguments: { title } } })
    } else if (!reply.method && reply.id === 2) {
      fs.writeFileSync(process.env.RIG5_RECEIPT, JSON.stringify({ pid: process.pid, parent: process.ppid, forms, writes, title, action }))
      gateway.stdin.end()
      break
    }
  }
  process.stdin.destroy()
} else {
  let config
  let worker
  for await (const line of lines(process.stdin)) {
    const { method, id, result, error, params } = JSON.parse(line)
    if (method === 'initialize') write({ id, result: { userAgent: 'scripted-codex/0.1' } })
    else if (method === 'config/read') write({ id, result: { layers: [] } })
    else if (method === 'thread/start') {
      config = params.config
      write({ id, result: { thread: { id: parent } } })
      notify('thread/started', { threadId: parent })
    } else if (method === 'turn/start') {
      write({ id, result: { turn: { id: turnId, status: 'inProgress' } } })
      worker = spawn(process.execPath, [process.argv[1], 'worker'], { stdio: ['pipe', 'pipe', 'inherit'] })
      const child = 'child-' + worker.pid
      const item = { type: 'subAgentActivity', kind: 'started', id: 'spawn', agentThreadId: child, agentPath: '/root/worker' }
      notify('item/started', { threadId: parent, turnId, item })
      notify('item/completed', { threadId: parent, turnId, item })
      notify('thread/started', { threadId: child })
      fs.writeFileSync(process.env.RIG5_RECEIPT + '.spawn', JSON.stringify({ parent: process.pid, child: worker.pid }))
      worker.stdout.pipe(process.stdout, { end: false })
      worker.once('close', code => {
        const status = code === 0 ? 'completed' : 'failed'
        notify('turn/completed', { threadId: child, turn: { id: 'child-turn', status } })
        notify('item/completed', { threadId: parent, turnId, item: { type: 'agentMessage', id: 'done', text: 'Child finished.' } })
        notify('turn/completed', { threadId: parent, turn: { id: turnId, status } })
      })
      send(worker.stdin, config)
    } else if (!method && worker) send(worker.stdin, { id, result, error })
    else if (id !== undefined) write({ id, result: {} })
  }
  worker?.stdin.end()
}
