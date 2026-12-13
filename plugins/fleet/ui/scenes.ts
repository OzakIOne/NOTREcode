import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { FleetHost } from '../src/contracts.ts'

/**
 * The Fleet panel (`plugins/fleet/src/ui/hosts-panel.ts`): no machine joined yet, the roster still being read, a server
 * that hosts no coordinator, and three hosts — one busy on a thread, one a person paused and annotated, one named before
 * it ever joined — on a desktop and on a phone.
 */

const at = 1_796_490_000_000
const minute = 60_000
const gib = 1024 ** 3

const host = (over: Partial<FleetHost> & Pick<FleetHost, 'id'>): FleetHost => ({
  name: '',
  connected: true,
  status: 'online',
  firstSeenAt: at - 7 * 24 * 60 * minute,
  lastSeenAt: at,
  platform: 'linux',
  arch: 'x64',
  cpus: 16,
  slots: 4,
  outstanding: 0,
  threads: [],
  freeDiskBytes: 220 * gib,
  freeMemoryBytes: 24 * gib,
  weight: 1,
  paused: false,
  pausedUntil: null,
  note: '',
  ...over,
})

const roster: ReadonlyArray<FleetHost> = [
  host({ id: 'cachyos', name: 'CachyOS tower', status: 'busy', outstanding: 3, threads: ['t-1'], weight: 4 }),
  host({
    id: 'mac-mini',
    platform: 'darwin',
    arch: 'arm64',
    cpus: 10,
    slots: 2,
    freeDiskBytes: 6 * gib,
    status: 'paused',
    paused: true,
    pausedUntil: at + 90 * minute,
    note: 'Runs the release builds; never lands',
  }),
  host({
    id: 'wsl-box',
    name: 'WSL box',
    connected: false,
    status: 'offline',
    lastSeenAt: 0,
    platform: 'unknown',
    arch: 'unknown',
    cpus: 0,
    slots: 0,
    freeDiskBytes: null,
    freeMemoryBytes: null,
    note: 'Windows; at most one suite',
  }),
]

const hosts = (list: ReadonlyArray<FleetHost>) => ({ operation: 'fleet.hosts', reply: { ok: true as const, output: { hosts: list } } })
const thread = { operation: 'threads.get', reply: { ok: true as const, output: { title: 'Shard the web system tests' } } }

export default defineScenes({
  plugin: 'fleet',
  scenes: [
    { id: 'fleet-hosts-empty', label: 'No machine has joined yet', state: 'empty', viewport: 'desktop', fixtures: [hosts([])] },
    { id: 'fleet-hosts-loading', label: 'The roster is still being read', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'fleet-hosts-error',
      label: 'This server hosts no coordinator',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'fleet.hosts', reply: { ok: false, error: 'FleetFailure: no coordinator runs on this server' } }],
    },
    {
      id: 'fleet-hosts-populated',
      label: 'A busy host on a thread, a paused one with a note, and one named before it joined',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [hosts(roster), thread],
    },
    { id: 'fleet-hosts-phone', label: 'The same hosts on a phone', state: 'phone', viewport: 'phone', fixtures: [hosts(roster), thread] },
  ],
})
