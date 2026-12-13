import { describe, expect, it } from 'vitest'
import { whyLines } from '../src/test-select.ts'

describe('test-select --why', () => {
  it('names each inert path and its reason beside what the answer added', () => {
    const lines = whyLines({
      _tag: 'Selected',
      files: ['tooling/agents-md/test/agents-md.test.ts'],
      recorded: 1,
      unrecorded: [],
      added: ['tree-guards'],
      inert: [{ path: 'plugins/backlog/src/ui/open.ts', why: 'comment-only' }],
    })
    expect(lines).toStrictEqual([
      'added: tree-guards',
      'plugins/backlog/src/ui/open.ts: comment-only — only comments or whitespace moved, so no test is selected for it',
    ])
  })

  it('names the paths that forced a full run', () => {
    expect(whyLines({ _tag: 'Full', reason: 'toolchain', paths: ['pnpm-lock.yaml'] })).toStrictEqual(['pnpm-lock.yaml: toolchain'])
  })
})
