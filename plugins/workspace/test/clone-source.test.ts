import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { cloneSourceOf, projectsClone } from '../src/clone-contracts.ts'

/** What Clone a repository… clones from, and the folder name it suggests, for each spelling a person pastes. */
describe('cloneSourceOf', () => {
  it('reads a GitHub owner/repo as its https clone URL', () => {
    assert.deepStrictEqual(cloneSourceOf('effect-ts/effect'), { url: 'https://github.com/effect-ts/effect.git', name: 'effect' })
    assert.deepStrictEqual(cloneSourceOf(' pingdotgg/t3code.git '), { url: 'https://github.com/pingdotgg/t3code.git', name: 't3code' })
  })

  it('keeps every URL form as typed and names the folder after its last segment', () => {
    assert.deepStrictEqual(cloneSourceOf('https://github.com/a/b.git'), { url: 'https://github.com/a/b.git', name: 'b' })
    assert.deepStrictEqual(cloneSourceOf('git@github.com:a/my-app.git'), { url: 'git@github.com:a/my-app.git', name: 'my-app' })
    assert.deepStrictEqual(cloneSourceOf('ssh://git@host:2222/srv/repo/'), { url: 'ssh://git@host:2222/srv/repo/', name: 'repo' })
    assert.deepStrictEqual(cloneSourceOf('/srv/git/tool.git'), { url: '/srv/git/tool.git', name: 'tool' })
  })
})

it('rejects a repository starting with a dash before dispatch to either client', () => {
  for (const vcs of ['git', 'jj'])
    assert.throws(() => Schema.decodeUnknownSync(projectsClone.input)({ source: '-bad', destination: '~/app', vcs }), /cannot start with a dash/u)
})
