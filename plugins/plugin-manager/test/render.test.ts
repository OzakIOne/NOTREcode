import { assert, describe, it } from '@effect/vitest'
import { ToolExposure } from '@notrecode/runtime-contracts/exposure'
import type { RenderSpec } from '@notrecode/runtime-contracts/exposure-presentation'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { Schema } from 'effect'
import type { UpdateStatus } from '../src/contracts.ts'
import { catalogEntries, installationUpdatesRender } from '../src/exposures.ts'

/**
 * What `notre installation updates` and `notre installation fetch` print (`plugin-manager`'s Update NOTREcode panel reads
 * the same answer): the checkout, then a line per revision waiting with the date it landed, then how to take them.
 */

const revision = (short: string, subject: string, author: string, at: number) => ({
  commit: `${short}${'0'.repeat(32)}`,
  short,
  subject,
  author,
  at,
})

const now = 1_764_800_000_000

const waiting: UpdateStatus = {
  checkout: {
    directory: '/srv/notrecode',
    vcs: 'git',
    remote: 'origin',
    branch: 'main',
    head: 'a1b2c3d4',
    headAt: now - 5 * 60 * 60_000,
    repositoryUrl: 'https://github.com/astahmer/notrecode',
  },
  behind: 2,
  ahead: 0,
  restart: 0,
  notRunning: [],
  restartPlan: null,
  incoming: [
    revision('yxvllqnt', 'fix(ui): align the backdrop fade', 'neolectron', now - 3 * 60 * 60_000),
    revision('tnwrytty', 'feat(ui): add the Koi Pond theme', 'Josselin', now - 2 * 24 * 60 * 60_000),
  ],
  files: 14,
  installs: true,
  fetchedAt: now - 3 * 60 * 60_000,
  canApply: true,
  blocked: null,
  changed: [],
  commands: ['cd /srv/notrecode', 'git fetch origin main', 'git merge --ff-only origin/main', 'pnpm install', 'notre serve'],
  unavailable: null,
}

describe('installation updates, as every channel prints it', () => {
  it('lists each waiting revision with the date it landed, in the same words as the web panel', () => {
    const lines = (renderOutput({ spec: installationUpdatesRender, output: waiting, now })?.lines ?? []).map(line => line.text)
    assert.includeMembers(lines, [
      '  yxvllqnt fix(ui): align the backdrop fade — neolectron · 3h ago',
      '  tnwrytty feat(ui): add the Koi Pond theme — Josselin · 2d ago',
    ])
    assert.strictEqual(lines[0], '/srv/notrecode (git) at a1b2c3d4, following origin/main')
    assert.strictEqual(lines[1], '2 new revision(s) · 14 files changed · fetched 2025-12-03T19:13:20.000Z')
  })

  it('names the revisions the checkout holds that the server does not run yet, and the restart that runs them', () => {
    const text = (output: UpdateStatus) => (renderOutput({ spec: installationUpdatesRender, output, now })?.lines ?? []).map(line => line.text)
    assert.include(
      text({ ...waiting, behind: 0, incoming: [], restart: 3 }),
      '3 revision(s) in the checkout this server does not run yet: `notre serve --restart` runs them.',
    )
    assert.notInclude(text(waiting).join('\n'), 'does not run yet')
  })
})

const text = (spec: RenderSpec, output: Schema.Json) => (renderOutput({ spec, output })?.lines ?? []).map(line => `${line.status ? '! ' : ''}${line.text}`)

describe('the plugin list’s own rows', () => {
  it('plugins history keeps the reason short and puts the recovery after every row, once per status', () => {
    const entry = catalogEntries.find(each => each._tag === 'Tool' && each.operation === 'plugins.history')
    const spec = entry?._tag === 'Tool' ? entry.render : undefined
    if (spec === undefined) return assert.fail('plugins.history declares a render spec')
    const reason = `installed-hello/hello.plugin.ts: IsolatedPluginFault: isolated plugin hello: its process exited with code 1: ${'at node:internal/main/run_main_module '.repeat(8)}code: 'MODULE_NOT_FOUND'`
    const rejected = { id: 5, at: 0, status: 'rejected', changed: ['installed-hello/hello.plugin.ts'], reason }
    const reverted = { id: 7, at: 0, status: 'reverted', changed: ['installed-greeter/greeter.plugin.ts'], reason: 'version 7 threw during probation' }
    const rendered = text(spec, [rejected, { ...rejected, id: 6 }, reverted, { id: 8, at: 0, status: 'active' }])
    const [first = '', second = '', third = '', good = '', ...footer] = rendered
    // Every row first: one line each, and no advice inside any of them.
    assert.strictEqual(rendered.filter(line => line.startsWith('#')).length, 4, rendered.join('\n'))
    assert.isFalse(
      rendered.slice(0, 4).some(line => line.includes('notre plugins')),
      'a row carries no recovery',
    )
    assert.include(first, '#5\t1970-01-01T00:00:00.000Z\trejected (changed files: installed-hello/hello.plugin.ts) — ')
    assert.include(first, 'IsolatedPluginFault')
    assert.isTrue(first.endsWith('…'), 'the cut is marked')
    assert.isBelow(first.length, 200, 'the fields beside the reason stay on screen')
    assert.isBelow(reason.length, 500, 'the fixture is the same long failure the QA report saw')
    // `changed` lists files, not one owner: two rows name their own file.
    assert.include(second, '(changed files: installed-hello/hello.plugin.ts)')
    assert.include(third, '(changed files: installed-greeter/greeter.plugin.ts)')
    assert.strictEqual(good, '#8\t1970-01-01T00:00:00.000Z\tactive')
    // Then the footer: a blank line and one copy of each command that acts on what the rows above showed.
    assert.deepStrictEqual(footer, [
      '',
      '`notre plugins history --json` has the whole reason; `notre plugins forget` drops the versions that never served',
      '',
      '`notre plugins history --json` has the whole reason; `notre plugins revert <id>` serves an earlier version again',
    ])
    assert.strictEqual(rendered.filter(line => line.includes('notre plugins forget')).length, 1, 'one copy, not one per rejected version')
    assert.strictEqual(rendered.filter(line => line.includes('notre plugins revert')).length, 1)
    // A list with nothing to recover from has no footer at all.
    assert.deepStrictEqual(text(spec, [{ id: 3, at: 0, status: 'active' }]), ['#3\t1970-01-01T00:00:00.000Z\tactive'])
    // An empty log still says why it is empty, and stays footer-free.
    assert.deepStrictEqual(text(spec, []), ['no plugin files have been loaded yet.'])
  })

  it('plugins revert names the version that serves now, and says what kept serving when the version did not load', () => {
    const entry = catalogEntries.find(each => each._tag === 'Tool' && each.operation === 'plugins.revert')
    const spec = entry?._tag === 'Tool' ? entry.render : undefined
    if (spec === undefined) return assert.fail('plugins.revert declares a render spec')
    assert.deepStrictEqual(
      text(spec, { _tag: 'Reverted', from: 5, target: 4, entry: 6, generation: 3, reason: 'reverted to version 4 on request', plugins: ['hello'] }),
      ['reverted to version 4 (now version 6, generation 3): hello'],
    )
    assert.deepStrictEqual(
      text(spec, { _tag: 'Reverted', entry: 7, generation: 3, reason: 'a version threw during probation', plugins: ['hello', 'greeter'] }),
      ['reverted (now version 7, generation 3): hello, greeter'],
    )
    assert.deepStrictEqual(text(spec, { _tag: 'Kept', entry: 5, generation: 3, reason: 'version 3 is already serving' }), ['! version 3 is already serving'])
  })

  it('every row decodes, and an operation is never both a tool and internal', () => {
    for (const entry of catalogEntries) if (entry._tag === 'Tool') Schema.decodeUnknownSync(ToolExposure)(entry)
    const tools = new Set(catalogEntries.flatMap(entry => (entry._tag === 'Tool' ? [entry.operation] : [])))
    const internal = catalogEntries.flatMap(entry => (entry._tag === 'Internal' ? [entry.operation] : []))
    assert.deepStrictEqual(
      internal.filter(id => tools.has(id)),
      [],
    )
  })
})
