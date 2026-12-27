import { assert, describe, it } from '@effect/vitest'
import type { AccountView } from '@notrecode/ai-accounts/contracts'
import { GitOutput } from '../src/code-state.ts'
import type { CodeState } from '../src/contracts.ts'
import { previewOf, type ProviderFacts } from '../src/providers.ts'

const code: CodeState = {
  root: '/work/app',
  origin: { host: 'github.com', repository: 'someone/app' },
  hasOrigin: true,
  branch: 'fix',
  commit: 'a'.repeat(40),
  commitOnRemote: true,
  branchOnOrigin: 'same',
  unpushedCommits: 0,
  branches: { names: ['fix', 'main', 'private-idea'], total: 3 },
  changed: GitOutput.changed(''),
  trackedSecrets: { names: [], total: 0 },
}

const facts: ProviderFacts = { version: '0.179.0', versionDetail: null, accounts: [], accountsDetail: null }

const account = (kind: 'codex' | 'claude', plan: string | undefined, more: Partial<AccountView['account']> = {}): AccountView => ({
  account: {
    id: `${kind}-1`,
    kind,
    displayName: 'One',
    host: 'local',
    profileDir: null,
    secret: null,
    provider: null,
    priority: 0,
    labels: [],
    allowExtraUsage: false,
    enabled: true,
    createdAt: 0,
    ...more,
  },
  auth: { account: `${kind}-1`, state: 'authenticated', method: null, detail: '', plan, checkedAt: 0 },
  quota: null,
  readDueAt: null,
})

describe('the address of origin', () => {
  it('names the host and the repository, never the sign-in the address holds', () => {
    const expected = { host: 'github.com', repository: 'someone/app' }
    assert.deepStrictEqual(GitOutput.origin('https://user:token-value@github.com/someone/app.git'), expected)
    assert.deepStrictEqual(GitOutput.origin('git@github.com:someone/app.git'), expected)
    assert.deepStrictEqual(GitOutput.origin('ssh://git@GitHub.com:22/someone/app/'), expected)
    for (const address of ['https://user:p@ss@github.com/someone/app', 'user:p@ss@github.com:someone/app.git'])
      assert.deepStrictEqual(GitOutput.origin(address), expected, 'a password may hold an @')
    assert.notInclude(JSON.stringify(GitOutput.origin('https://github.com/someone/app?access_token=token-value')), 'token-value')
  })

  it('an address that still holds an @ after its host is read has no known repository', () => {
    assert.isNull(GitOutput.origin('https://user:123/ss@host/o/r'))
  })

  it('a folder on this machine is no host', () => {
    for (const local of ['/srv/app.git', '../app', 'file:///srv/app.git', 'C:/srv/app']) assert.isNull(GitOutput.origin(local), local)
  })
})

describe('changed files', () => {
  it('a rename counts once, and a file named like a key comes first', () => {
    assert.deepStrictEqual(GitOutput.status('R  new.ts\0old.ts\0 M src/a.ts\0?? .env.local\0?? prod.tfvars\0'), [
      { path: '.env.local', untracked: true, looksSecret: true },
      { path: 'prod.tfvars', untracked: true, looksSecret: true },
      { path: 'new.ts', untracked: false, looksSecret: false },
      { path: 'src/a.ts', untracked: false, looksSecret: false },
    ])
  })
})

describe('more changes than a person reads', () => {
  const status = (count: number, line: (index: number) => string) => Array.from({ length: count }, (_, index) => `${line(index)}\0`).join('')
  const changes = (output: string) => previewOf('claude', { ...code, changed: GitOutput.changed(output) }, { ...facts, version: '2.1.354' })
  const edits = (output: string) => changes(output).leaves.find(each => each.what.startsWith('Changes'))?.names

  it('60 tracked edits are 60, with 10 left out of the list', () => {
    const names = edits(status(60, index => ` M src/${index}.ts`))
    assert.strictEqual(names?.total, 60)
    assert.strictEqual(names?.names.length, 50)
    assert.strictEqual(names?.more, 10)
  })

  it('60 new key files do not hide the one tracked edit, nor a tracked key file that changed', () => {
    const output = `${status(60, index => `?? ${index}/.env`)} M src/a.ts\0 M server.pem\0`
    assert.deepStrictEqual(edits(output), { names: ['src/a.ts'], total: 1 })
    assert.include(changes(output).warnings.join('\n'), 'leaves uncommitted changes to files named like keys out')
  })
})

describe('what Claude Code would upload', () => {
  const claude = (change: Partial<CodeState>) => previewOf('claude', { ...code, ...change }, { ...facts, version: '2.1.354' })

  it('a repository with no remote: yes, and it says the history of all branches goes', () => {
    const preview = claude({ origin: null, hasOrigin: false, branchOnOrigin: 'missing' })
    assert.strictEqual(preview.upload, 'yes')
    assert.match(preview.warnings[0] ?? '', /would upload a copy of this repository, with the history of all its branches/u)
    const copy = preview.leaves.find(each => each.what.includes('history'))
    assert.strictEqual(copy?.when, 'always')
    assert.deepStrictEqual(copy?.names?.names, ['fix', 'main', 'private-idea'])
  })

  it('a github.com repository: maybe, because its access is not readable here', () => {
    const preview = claude({})
    assert.strictEqual(preview.upload, 'maybe')
    assert.include(preview.unknown.join('\n'), 'Whether the Claude GitHub App has access')
    assert.match(preview.warnings[0] ?? '', /CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1/u)
  })

  it('another host: only when asked; no commit: nothing', () => {
    assert.strictEqual(claude({ origin: { host: 'gitlab.com', repository: 'someone/app' } }).upload, 'only-if-asked')
    const empty = claude({ commit: null })
    assert.strictEqual(empty.upload, 'no')
    assert.deepStrictEqual(
      empty.leaves.map(each => each.when),
      ['always'],
    )
  })

  it('names committed key files, and leaves untracked files and edited key files out of the changes', () => {
    const preview = claude({
      trackedSecrets: { names: ['deploy/server.pem'], total: 1 },
      changed: GitOutput.changed(' M .env\0 M src/a.ts\0?? notes.txt\0'),
    })
    assert.deepStrictEqual(preview.leaves.find(each => each.what.startsWith('Changes'))?.names, { names: ['src/a.ts'], total: 1 })
    assert.deepStrictEqual(preview.leaves.find(each => each.what.includes('keys'))?.names, { names: ['deploy/server.pem'], total: 1 })
  })

  it('a branch that is not on origin is said before the start', () => {
    const preview = claude({ branchOnOrigin: 'missing', unpushedCommits: 2 })
    assert.include(preview.works, 'not your branch')
    assert.include(preview.warnings.join('\n'), '2 commits are on this machine only')
  })
})

describe('what Codex would take', () => {
  it('only the message, and it says new threads may be read-only', () => {
    const preview = previewOf('codex', { ...code, changed: GitOutput.changed(' M a.ts\0') }, facts)
    assert.deepStrictEqual(
      preview.leaves.map(each => each.what),
      ['Your message, and the pictures you attach to it'],
    )
    assert.include(preview.warnings.join('\n'), '#68605')
    assert.include(preview.warnings.join('\n'), '1 changed file is not committed')
  })
})

describe('what stays unknown', () => {
  it('a version that could not be read is unknown, an old Codex is a no', () => {
    assert.strictEqual(previewOf('codex', code, { ...facts, version: null }).cli.supports, 'unknown')
    assert.strictEqual(previewOf('codex', code, { ...facts, version: '0.174.9' }).cli.supports, 'no')
    assert.strictEqual(previewOf('codex', code, { ...facts, version: '0.175.0' }).cli.supports, 'yes')
    assert.strictEqual(previewOf('claude', code, { ...facts, version: '2.1.100' }).cli.supports, 'unknown')
  })

  it('a plan is listed, not listed, or unknown when nobody read it', () => {
    const listed = (kind: 'codex' | 'claude', plan: string | undefined) =>
      previewOf(kind, code, { ...facts, accounts: [account(kind, plan)] }).accounts[0]?.planListed
    assert.strictEqual(listed('codex', 'plus'), 'yes')
    assert.strictEqual(listed('codex', 'go'), 'no')
    assert.strictEqual(listed('codex', undefined), 'unknown')
    assert.strictEqual(listed('claude', 'max'), 'yes')
    assert.strictEqual(listed('claude', 'enterprise'), 'unknown')
  })

  it('accounts nobody could read are not "no account"', () => {
    const detail = 'You have no access to `accounts.list`, so this is unknown.'
    assert.strictEqual(previewOf('codex', code, { ...facts, accounts: null, accountsDetail: detail }).accountsDetail, detail)
  })

  it('an account on another machine or turned off is not offered', () => {
    const accounts = [account('codex', 'pro', { host: 'worker-1' }), account('codex', 'pro', { enabled: false })]
    assert.deepStrictEqual(previewOf('codex', code, { ...facts, accounts }).accounts, [])
  })
})
