import { assert, describe, it } from 'vitest'
import { builtinOperations } from '../src/exposed/builtin-operations.gen.ts'
import { ownedCall } from '../src/on-server.ts'

describe('thread metadata in the shipped command table', () => {
  it.each(['rename', 'archive', 'unarchive', 'mark', 'markAllRead', 'see'])('routes threads.%s to the running server', name => {
    const entry = builtinOperations.find(row => row.operation === `threads.${name}`)
    assert.strictEqual(entry?.kind, 'mutation')
    assert.isTrue(ownedCall({ route: entry?.cli?.server, input: {} }))
  })
})
