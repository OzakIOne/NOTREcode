import { assert, describe, it } from '@effect/vitest'
import { HostOwners, type ProcessOwner } from '../src/attribute.ts'
import type { PsRow } from '../src/parse.ts'

const row = (pid: number, ppid: number, command: string): PsRow => ({ pid, ppid, cpuPercent: 0, memoryBytes: 0, cpuTimeMs: 0, command })

/**
 * A machine: launchd, the owner's shell and editor, the NOTREcode server (812) with a claude turn and a vitest run under
 * it, the processes supervisor (700) with one supervised dev server (701) and its child, and a fleet worker.
 */
const machine: ReadonlyArray<PsRow> = [
  row(1, 0, '/sbin/launchd'),
  row(500, 1, '/bin/zsh -l'),
  row(501, 500, '/Applications/Zed.app/Contents/MacOS/zed'),
  row(812, 500, 'notre serve :7340'),
  row(900, 812, '/Users/me/.local/bin/claude --print --output-format stream-json'),
  row(901, 900, '/bin/zsh -c pnpm test'),
  row(950, 812, 'node /repo/node_modules/vitest/vitest.mjs run plugins/x'),
  row(951, 950, 'node /repo/node_modules/tinypool/dist/process.js'),
  row(960, 812, 'notre plugin codemode'),
  row(700, 1, 'notre supervisor .notrecode'),
  row(701, 700, '/bin/sh -c pnpm run dev'),
  row(702, 701, 'node vite --port 5173'),
  row(800, 1, 'notre worker box-1'),
  row(801, 800, '/usr/bin/codex exec'),
  row(600, 500, '/Users/me/.local/bin/claude'),
  row(610, 500, 'node /other/repo/node_modules/vitest/vitest.mjs run'),
]

describe('attributeOwners', () => {
  const owners = HostOwners.attribute({
    rows: machine,
    selfPid: 812,
    home: null,
    supervised: [{ pid: 701, name: 'dev', thread: 'thread-a' }],
    probes: new Set(),
    harnesses: [],
  })

  it('names the server itself and leaves the owner’s own processes unowned', () => {
    assert.deepStrictEqual(owners.get(812), { kind: 'server', label: 'NOTREcode server', thread: null })
    assert.strictEqual(owners.get(500), undefined)
    assert.strictEqual(owners.get(501), undefined)
    assert.strictEqual(owners.get(1), undefined)
  })

  it('names harness CLIs and test runs under the server, and their children with them', () => {
    assert.deepStrictEqual(owners.get(900), { kind: 'harness', label: 'claude', thread: null })
    assert.deepStrictEqual(owners.get(901), { kind: 'harness', label: 'claude', thread: null })
    assert.deepStrictEqual(owners.get(950), { kind: 'test', label: 'vitest', thread: null })
    assert.deepStrictEqual(owners.get(951), { kind: 'test', label: 'vitest', thread: null })
    assert.deepStrictEqual(owners.get(960), { kind: 'child', label: 'notre plugin codemode', thread: null })
  })

  it('names the thread of a harness CLI its runtime recorded, down its tree', () => {
    const recorded = HostOwners.attribute({
      rows: machine,
      selfPid: 812,
      home: null,
      supervised: [],
      probes: new Set(),
      harnesses: [
        { pid: 900, agent: 'claude-code', thread: 'thread-b' },
        { pid: 600, agent: 'claude-code', thread: 'thread-c' },
      ],
    })
    assert.deepStrictEqual(recorded.get(900), { kind: 'harness', label: 'claude-code', thread: 'thread-b' })
    assert.deepStrictEqual(recorded.get(901), { kind: 'harness', label: 'claude-code', thread: 'thread-b' })
    assert.deepStrictEqual(recorded.get(600), { kind: 'harness', label: 'claude-code', thread: 'thread-c' })
  })

  it('names the supervisor and each supervised process with the thread that started it, down its tree', () => {
    assert.deepStrictEqual(owners.get(700), { kind: 'supervisor', label: 'notre supervisor .notrecode', thread: null })
    assert.deepStrictEqual(owners.get(701), { kind: 'supervised', label: 'dev', thread: 'thread-a' })
    assert.deepStrictEqual(owners.get(702), { kind: 'supervised', label: 'dev', thread: 'thread-a' })
  })

  it('names a fleet worker, with what it runs under it', () => {
    assert.deepStrictEqual(owners.get(800), { kind: 'worker', label: 'notre worker box-1', thread: null })
    assert.deepStrictEqual(owners.get(801), { kind: 'worker', label: 'notre worker box-1', thread: null })
  })

  it('leaves a harness CLI or a test run the person started themselves unowned', () => {
    assert.strictEqual(owners.get(600), undefined)
    assert.strictEqual(owners.get(610), undefined)
  })

  it('offers End only for what this server or its supervisor started', () => {
    const endable = [...owners].filter(([, owner]) => HostOwners.killable(owner)).map(([pid]) => pid)
    assert.deepStrictEqual(
      endable.toSorted((left, right) => left - right),
      [701, 702, 900, 901, 950, 951, 960],
    )
  })

  it('names a terminal as the Processes panel does, with the thread its name carries', () => {
    const rows = [...machine, row(710, 700, '/bin/zsh -l')]
    const named = HostOwners.attribute({
      rows,
      selfPid: 812,
      home: null,
      supervised: [{ pid: 710, name: 'terminal:0c8cd44f-c9f8:p247', thread: null }],
      probes: new Set(),
      harnesses: [],
    })
    assert.deepStrictEqual(named.get(710), { kind: 'supervised', label: 'Terminal p247', thread: '0c8cd44f-c9f8' })
  })

  it('counts the probes the sampler runs as the server itself, not as a server child', () => {
    const rows = [...machine, row(970, 812, 'ps -Aww -o pid=,ppid=,pcpu=,rss=,time=,stat=,args='), row(971, 812, 'df -P -k /Users/me')]
    const sampled = HostOwners.attribute({ rows, selfPid: 812, home: null, supervised: [], probes: new Set([970, 971]), harnesses: [] })
    assert.deepStrictEqual(sampled.get(970), { kind: 'server', label: 'NOTREcode server', thread: null })
    assert.deepStrictEqual(sampled.get(971), { kind: 'server', label: 'NOTREcode server', thread: null })
    assert.isFalse(HostOwners.killable(sampled.get(970)))
  })

  it('survives a parent cycle a racing ps can print', () => {
    const cyclic = HostOwners.attribute({
      rows: [row(10, 11, 'a'), row(11, 10, 'b')],
      selfPid: 999,
      home: null,
      supervised: [],
      probes: new Set(),
      harnesses: [],
    })
    assert.strictEqual(cyclic.size, 0)
  })
})

describe('threadUsage', () => {
  it('ranks threads by total CPU, breaking ties by total memory', () => {
    const rows = [
      { ...row(1, 0, 'dev'), cpuPercent: 10, memoryBytes: 300 },
      { ...row(2, 0, 'build'), cpuPercent: 6, memoryBytes: 200 },
      { ...row(3, 2, 'worker'), cpuPercent: 4, memoryBytes: 200 },
      { ...row(4, 0, 'test'), cpuPercent: 11, memoryBytes: 100 },
    ]
    const owners = new Map<number, ProcessOwner>([
      [1, { kind: 'supervised', label: 'dev', thread: 'a' }],
      [2, { kind: 'supervised', label: 'build', thread: 'b' }],
      [3, { kind: 'supervised', label: 'worker', thread: 'b' }],
      [4, { kind: 'supervised', label: 'test', thread: 'c' }],
    ])
    assert.deepStrictEqual(HostOwners.threads({ rows, owners }), [
      { thread: 'c', processes: 1, cpuPercent: 11, memoryBytes: 100 },
      { thread: 'b', processes: 2, cpuPercent: 10, memoryBytes: 400 },
      { thread: 'a', processes: 1, cpuPercent: 10, memoryBytes: 300 },
    ])
  })

  it('sums what each thread started, its harness CLIs and their children included, heaviest first (Chrome’s task manager per tab)', () => {
    const rows = [
      ...machine,
      row(703, 700, '/bin/sh -c pnpm test --watch'),
      row(704, 703, '/Users/me/.local/bin/codex exec'),
      row(705, 704, 'node /repo/node_modules/vitest/vitest.mjs'),
    ].map(each => ({ ...each, cpuPercent: each.pid >= 703 ? 20 : 1, memoryBytes: 100 }))
    const owners = HostOwners.attribute({
      rows,
      selfPid: 812,
      home: null,
      supervised: [
        { pid: 701, name: 'dev', thread: 'thread-a' },
        { pid: 703, name: 'tests', thread: 'thread-b' },
      ],
      probes: new Set(),
      harnesses: [],
    })
    assert.deepStrictEqual(owners.get(704), { kind: 'harness', label: 'codex', thread: 'thread-b' }, 'a CLI a thread’s process started is that thread’s')
    assert.deepStrictEqual(HostOwners.threads({ rows, owners }), [
      { thread: 'thread-b', processes: 3, cpuPercent: 60, memoryBytes: 300 },
      { thread: 'thread-a', processes: 2, cpuPercent: 2, memoryBytes: 200 },
    ])
  })
})

describe('ownerUsage', () => {
  /**
   * After a server restart the session helpers it left running have launchd as their parent; one the new server started has
   * the server. `home` tells this installation's from another's.
   */
  const kept: ReadonlyArray<PsRow> = [
    ...machine,
    row(2000, 1, 'notre keeper session-1 for /Users/me/.notrecode'),
    row(2001, 2000, '/Users/me/.local/bin/claude --print'),
    row(2002, 2001, '/bin/zsh -c ls'),
    row(2010, 812, 'notre keeper session-2 for /Users/me/.notrecode'),
    row(2011, 2010, '/Users/me/.local/bin/claude --print'),
    row(2020, 1, '/Users/me/Library/keepers/native-keeper session-3 for /Users/me/.notrecode'),
    row(2021, 2020, '/Users/me/.local/bin/vibe --output streaming'),
    row(2100, 1, 'notre keeper session-4 for /Users/me/scratch/.notrecode'),
    row(2101, 2100, '/Users/me/.local/bin/claude --print'),
  ]
  const keptOwners = HostOwners.attribute({
    rows: kept,
    selfPid: 812,
    home: '/Users/me/.notrecode',
    supervised: [],
    probes: new Set(),
    harnesses: [{ pid: 2001, agent: 'claude-code', thread: 'thread-a' }],
  })

  it('counts this installation’s session helpers and their CLIs as its own, whether or not the server restarted since', () => {
    const helper: ProcessOwner = { kind: 'helper', label: 'Agent session helpers', thread: null }
    assert.deepStrictEqual(keptOwners.get(2000), { ...helper, thread: 'thread-a' }, 'the thread of the CLI it keeps')
    assert.deepStrictEqual(keptOwners.get(2010), helper)
    assert.deepStrictEqual(keptOwners.get(2020), helper)
    assert.deepStrictEqual(keptOwners.get(2002), { kind: 'harness', label: 'claude-code', thread: 'thread-a' })
    assert.deepStrictEqual(keptOwners.get(2011), { kind: 'harness', label: 'claude', thread: null })
    assert.deepStrictEqual(keptOwners.get(2021), { kind: 'harness', label: 'vibe', thread: null })
    assert.strictEqual(HostOwners.usage({ rows: kept, owners: keptOwners }).find(entry => entry.owner.kind === 'helper')?.processes, 3)
    assert.strictEqual(HostOwners.threads({ rows: kept, owners: keptOwners }).find(entry => entry.thread === 'thread-a')?.processes, 3)
  })

  it('knows each agent before and after a restart, recorded or not, with what it runs under, and no tool of an agent', () => {
    const rows = [
      ...kept,
      row(2003, 2001, '/opt/bin/tsrs --lsp'),
      // An agent another agent's shell started, and one the server started that no runtime has recorded yet.
      row(2004, 2001, '/bin/zsh -c review'),
      row(2005, 2004, '/usr/bin/codex exec'),
      row(2030, 812, '/Users/me/.local/bin/copilot --acp'),
    ]
    const harnesses = [{ pid: 960, agent: 'custom', thread: 'thread-d' }]
    const owners = HostOwners.attribute({ rows, selfPid: 812, home: '/Users/me/.notrecode', supervised: [], probes: new Set(), harnesses })
    const agents = HostOwners.agents({ rows, owners, harnesses })
    assert.deepStrictEqual(
      rows.map(each => each.pid).filter(pid => agents.has(pid) && HostOwners.killable(owners.get(pid))),
      [900, 960, 2001, 2011, 2021, 2004, 2005, 2030],
    )
    assert.deepStrictEqual(
      [901, 950, 2002, 2003].filter(pid => agents.has(pid)),
      [],
      'a tool an agent started is not an agent',
    )
  })

  it('leaves another installation’s helper and its CLI in the shared row, and ends neither', () => {
    assert.deepStrictEqual(
      [2100, 2101].map(pid => keptOwners.get(pid)?.kind),
      ['notre', 'notre'],
    )
    assert.deepStrictEqual(
      [2000, 2001, 2100, 2101].filter(pid => HostOwners.killable(keptOwners.get(pid))),
      [2001],
    )
  })

  it('sums each owner once and folds every other installation’s notre process into one row', () => {
    const rows = [...machine, row(1000, 500, 'notre serve :7341'), row(1001, 1000, '/Users/me/.local/bin/claude'), row(1100, 1, 'notre tui')].map(each => ({
      ...each,
      cpuPercent: 1,
      memoryBytes: 10,
    }))
    const usage = HostOwners.usage({ rows, owners: HostOwners.attribute({ rows, selfPid: 812, home: null, supervised: [], probes: new Set(), harnesses: [] }) })
    const others = usage.filter(entry => entry.owner.kind === 'notre')
    assert.deepStrictEqual(others, [
      { owner: { kind: 'notre', label: 'Other notrecode processes', thread: null }, processes: 3, cpuPercent: 3, memoryBytes: 30 },
    ])
    assert.deepStrictEqual(
      others.map(entry => entry.owner),
      [HostOwners.attribute({ rows, selfPid: 812, home: null, supervised: [], probes: new Set(), harnesses: [] }).get(1000)],
      'a process carries the row’s name, so pressing the row lists it',
    )
    assert.deepStrictEqual(
      usage.find(entry => entry.owner.kind === 'server'),
      { owner: { kind: 'server', label: 'NOTREcode server', thread: null }, processes: 1, cpuPercent: 1, memoryBytes: 10 },
    )
  })
})
