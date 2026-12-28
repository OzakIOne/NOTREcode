import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { makeSaved } from '../src/saved.ts'
import { openSession } from '../src/session.ts'

// A separate process checks framing, initialization order and the actual profile passed to Codex.
// An absolute executable path makes it impossible to fall through to a real installation on PATH.
const fake = `#!/usr/bin/env node
const methods = ['initialize','initialized','account/rateLimits/read','account/rateLimitResetCredit/consume']
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  const lines = buffer.split('\\n')
  buffer = lines.pop()
  for (const line of lines) {
    const {id,method,params} = JSON.parse(line)
    if (method !== methods.shift() || process.argv[2] !== 'app-server') process.exit(1)
    if (method === 'initialized') continue
    const result = id === 1 ? {} : id === 2 ? {
      accountId: process.env.CODEX_HOME,
      rateLimits: {limitId:'codex', primary:null, secondary:{windowDurationMins:10080,usedPercent:100,resetsAt:43201}},
      rateLimitResetCredits:{availableCount:2,credits:['first','selected'].map(id=>({id,status:'available',resetType:'codexRateLimits',expiresAt:null}))}
    } : {outcome: params.creditId === 'selected' && params.idempotencyKey ? 'reset' : 'noCredit'}
    console.log(JSON.stringify({id,result}))
  }
})
`

it.effect('uses the selected credit on the same isolated app-server that reported it', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const profile = yield* fs.makeTempDirectoryScoped({ prefix: 'saved-reset-' })
    const binary = path.join(profile, 'fake-codex')
    yield* fs.writeFileString(binary, fake)
    yield* fs.chmod(binary, 0o700)
    const session = yield* openSession(profile, binary)
    const store = yield* makeSaved
    const target = { account: 'Emi', identity: profile, credit: 'selected' }
    expect(yield* store.use(target, session)).toEqual({ left: 1, answer: 'Reset used.' })
  }).pipe(Effect.scoped, Effect.provide(SqliteClient.layer({ filename: ':memory:' })), Effect.provide(NodeServices.layer)),
)
