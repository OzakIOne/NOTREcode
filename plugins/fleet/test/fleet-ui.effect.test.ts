import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect, Schema } from 'effect'
import { FleetHost } from '../src/contracts.ts'
import { FleetChipMessage, FleetChipNoDeps, PollHosts } from '../src/ui/fleet-chip.ts'
import { CopyJoin, Enroll, ForgetHost, HostsMessage, HostsPanelNoDeps, LoadCandidates, LoadHosts, LoadTitles, SetHost, Tick } from '../src/ui/hosts-panel.ts'
import { fleetChip, fleetHostsPanel } from '../src/ui-metadata.ts'
import scenes from '../ui/scenes.ts'

/**
 * The Fleet panel (dshfiles' Hosts page, Tailscale's Machines list) and the status bar's host count, as Effect UI islands
 * driven through their commands: every control is a fleet.hostSet, fleet.hostForget or fleet.enroll call.
 */

const at = 1_796_490_000_000
const Hosts = Schema.Struct({ hosts: Schema.Array(FleetHost) })
const populated = scenes.scenes.find(scene => scene.id === 'fleet-hosts-populated')
const answer = populated?.fixtures.find(fixture => fixture.operation === 'fleet.hosts')?.reply
const roster = Schema.decodeUnknownSync(Hosts)(answer?.ok === true ? answer.output : null).hosts

const host = (id: string) => Locator.attr('data-fleet-host', id)
const inHost = (id: string, locator: Locator.Locator) => Locator.inside(host(id), locator)
const toggle = (id: string) => inHost(id, Locator.attr('aria-expanded'))
const join = 'notre worker join ws://100.64.0.7:7341 --token 0f1e2d'
const untitled = HostsMessage.Titled({ titles: { 't-1': '' } })

describe('fleet: declared as islands', () => {
  it('declares the panel kind and the status bar item as islands of the plugin', () => {
    assert.deepInclude(fleetHostsPanel, {
      _tag: 'PanelKind',
      id: 'fleet.hosts',
      multiple: true,
      source: { _tag: 'Island', module: '@notrecode/fleet/ui/hosts-panel' },
    })
    assert.deepInclude(fleetChip, { _tag: 'SlotItem', slot: 'statusbar.items', source: { _tag: 'Island', module: '@notrecode/fleet/ui/fleet-chip' } })
  })

  it('declares every entry state, and the populated roster decodes as fleet.hosts', () => {
    assert.deepStrictEqual(scenes.scenes.map(scene => scene.state).sort(), ['empty', 'error', 'loading', 'phone', 'populated'])
    assert.deepStrictEqual(
      roster.map(entry => entry.status),
      ['busy', 'paused', 'offline'],
    )
  })
})

describe('fleet: the Fleet panel', () => {
  it.effect('lists each host with its status, resources, work and note, and says when none joined', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HostsPanelNoDeps, {})
      s.expectHas(LoadHosts.make({ delayMillis: 0 }))
        .expect(Locator.text('Loading hosts…'))
        .toHaveCount(1)
        .resolve(LoadHosts, HostsMessage.Seen({ hosts: roster, now: at }))
        .expectHas(LoadTitles.make({ ids: ['t-1'] }))
        .resolve(LoadTitles, HostsMessage.Titled({ titles: { 't-1': 'Shard the web system tests' } }))
        .expect(Locator.attr('data-fleet-count'))
        .toHaveText('3 hosts · 2 connected · 1 paused')
        .expect(inHost('cachyos', Locator.attr('data-fleet-status')))
        .toHaveText('Busy · 3/4')
        .expect(inHost('cachyos', Locator.attr('data-fleet-weight-badge')))
        .toHaveText('×4')
        .expect(inHost('cachyos', Locator.attr('data-fleet-threads')))
        .toHaveText('Working on Shard the web system tests')
        .expect(inHost('mac-mini', Locator.attr('data-fleet-status')))
        .toHaveText('Paused · 2h left')
        .expect(inHost('wsl-box', Locator.attr('data-fleet-status')))
        .toHaveText('Never connected')
        .expect(inHost('wsl-box', Locator.attr('data-fleet-name')))
        .toHaveText('WSL box')
        .expect(inHost('wsl-box', Locator.attr('data-fleet-id')))
        .toHaveText('wsl-box')
        .expect(inHost('wsl-box', Locator.attr('data-fleet-note')))
        .toHaveText('Windows; at most one suite')
        // The poll that keeps the list true ends on a failure, which polls no more.
        .expectExact(LoadHosts.make({ delayMillis: 5_000 }))
        .resolve(LoadHosts, HostsMessage.Seen({ hosts: [], now: at }))
        .expect(Locator.attr('data-fleet-state', 'empty'))
        .toHaveText('No machine has joined yet. Add a machine to run tests and turns on it.')
        .resolve(LoadHosts, HostsMessage.Failed({ message: 'no coordinator runs on this server — retry, or ⌘K › Traces to see why' }))
        .expect(Locator.attr('data-fleet-state', 'error'))
        .toHaveText('no coordinator runs on this server — retry, or ⌘K › Traces to see why')
        .expectNone()
    }),
  )

  it.effect('renames, weighs, pauses, resumes and annotates the open host through fleet.hostSet, then reads the roster again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HostsPanelNoDeps, {})
      s.resolve(LoadHosts, HostsMessage.Seen({ hosts: roster, now: at }))
        .resolve(LoadTitles, untitled)
        .click(toggle('wsl-box'))
        .expect(Locator.attr('data-fleet-controls', 'wsl-box'))
        .toHaveCount(1)
        .expect(Locator.attr('data-fleet-name-save', 'wsl-box'))
        .toBeDisabled()
        .type(Locator.attr('data-fleet-name-input', 'wsl-box'), ' Windows box ')
        .click(Locator.attr('data-fleet-name-save', 'wsl-box'))
        .expectHas(SetHost.make({ input: { host: 'wsl-box', name: 'Windows box' } }))
        .resolve(SetHost, HostsMessage.Changed())
        .expectExact(LoadHosts.make({ delayMillis: 0 }))
        .click(inHost('wsl-box', Locator.attr('data-fleet-weight', '4')))
        .resolve(SetHost.make({ input: { host: 'wsl-box', weight: 4 } }), HostsMessage.Changed())
        .click(inHost('wsl-box', Locator.attr('data-fleet-pause', '0')))
        .resolve(SetHost.make({ input: { host: 'wsl-box', pauseMinutes: 0 } }), HostsMessage.Changed())
        .type(Locator.attr('data-fleet-note-input', 'wsl-box'), 'Windows; never lands')
        .click(Locator.attr('data-fleet-note-save', 'wsl-box'))
        .resolve(SetHost.make({ input: { host: 'wsl-box', note: 'Windows; never lands' } }), HostsMessage.Changed())
        .click(toggle('mac-mini'))
        .expect(Locator.attr('data-fleet-controls', 'wsl-box'))
        .toBeAbsent()
        .click(Locator.attr('data-fleet-resume', 'mac-mini'))
        .resolve(SetHost.make({ input: { host: 'mac-mini', resume: true } }), HostsMessage.Changed())
        .resolve(LoadHosts, HostsMessage.Failed({ message: 'stopped' }))
        .expectNone()
    }),
  )

  it.effect('previews what Forget removes, forgets only once confirmed, and shows the refusal for a connected host', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HostsPanelNoDeps, {})
      s.resolve(LoadHosts, HostsMessage.Seen({ hosts: roster, now: at }))
        .resolve(LoadTitles, untitled)
        .click(toggle('wsl-box'))
        .click(Locator.attr('data-fleet-forget', 'wsl-box'))
        .resolve(
          ForgetHost.make({ host: 'wsl-box', confirm: false }),
          HostsMessage.ForgetPreviewed({ host: 'wsl-box', summary: 'would forget WSL box (wsl-box) with its note' }),
        )
        .expect(Locator.attr('data-fleet-forget-preview', 'wsl-box'))
        .toHaveText('Would forget WSL box (wsl-box) with its note.ForgetCancel')
        .click(Locator.attr('data-fleet-forget-confirm', 'wsl-box'))
        .resolve(ForgetHost.make({ host: 'wsl-box', confirm: true }), HostsMessage.Changed())
        .expect(Locator.attr('data-fleet-controls'))
        .toBeAbsent()
        .resolve(LoadHosts, HostsMessage.Seen({ hosts: roster.filter(entry => entry.id !== 'wsl-box'), now: at }))
        .click(toggle('cachyos'))
        .click(Locator.attr('data-fleet-forget', 'cachyos'))
        .resolve(ForgetHost, HostsMessage.Failed({ message: 'cachyos is connected — notre fleet drain cachyos --confirm' }))
        .expect(Locator.attr('data-fleet-state', 'error'))
        .toHaveText('cachyos is connected — notre fleet drain cachyos --confirm')
        .resolve(LoadHosts, HostsMessage.Failed({ message: 'stopped' }))
        .expectNone()
    }),
  )

  it.effect('shows the join command with a countdown, copies it, names a suggested machine and renews it once it expires', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HostsPanelNoDeps, {})
      s.resolve(LoadHosts, HostsMessage.Seen({ hosts: [], now: at }))
        .click(Locator.attr('data-fleet-add'))
        .expectHas(Enroll.make())
        .expectHas(LoadCandidates.make())
        .resolve(
          LoadCandidates,
          HostsMessage.CandidatesSeen({
            candidates: { candidates: [{ name: 'studio', address: 'studio.tail0000.ts.net', os: 'macOS', online: true, source: 'tailscale' }], notes: [] },
          }),
        )
        .resolve(Enroll, HostsMessage.JoinShown({ command: join, expiresAt: at + 600_000, now: at }))
        .expect(Locator.inside(Locator.attr('data-fleet-join'), Locator.tag('pre')))
        .toHaveText(join)
        .expect(Locator.attr('data-fleet-join-expiry'))
        .toHaveText('Expires in 10:00 · joins under its hostname; --id <name> picks another')
        .expect(Locator.attr('data-fleet-join-loopback'))
        .toBeAbsent()
        .click(Locator.attr('data-fleet-join-copy'))
        .resolve(CopyJoin.make({ text: join }), HostsMessage.JoinCopied({ copied: true }))
        .expect(Locator.attr('data-fleet-join-copy'))
        .toHaveAttribute('aria-label', 'Copied')
        .click(Locator.attr('data-fleet-setup', 'studio'))
        .expect(Locator.attr('data-fleet-join-target', 'studio'))
        .toHaveText('On studio, run:')
        .expect(Locator.inside(Locator.attr('data-fleet-join'), Locator.tag('pre')))
        .toHaveText(`${join} --id studio`)
        .resolve(Tick, HostsMessage.Ticked({ now: at + 600_000 }))
        .expect(Locator.attr('data-fleet-join-expiry'))
        .toHaveText('Expired · issuing a new command…')
        .expectHas(Enroll.make())
        .resolve(Enroll, HostsMessage.JoinShown({ command: `${join}aa`, expiresAt: at + 1_200_000, now: at + 600_000 }))
        .expect(Locator.inside(Locator.attr('data-fleet-join'), Locator.tag('pre')))
        .toHaveText(`${join}aa --id studio`)
        .click(Locator.text('Done'))
        .expect(Locator.attr('data-fleet-join'))
        .toBeAbsent()
        .resolve(Tick, HostsMessage.Ticked({ now: at + 601_000 }))
        .resolve(LoadHosts, HostsMessage.Failed({ message: 'stopped' }))
        .expectNone()
    }),
  )

  it.effect('names the setting when the join command points at loopback, which no other machine reaches', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HostsPanelNoDeps, {})
      s.resolve(LoadHosts, HostsMessage.Seen({ hosts: [], now: at }))
        .click(Locator.attr('data-fleet-add'))
        .resolve(LoadCandidates, HostsMessage.CandidatesSeen({ candidates: { candidates: [], notes: [] } }))
        .resolve(Enroll, HostsMessage.JoinShown({ command: 'notre worker join ws://127.0.0.1:7341 --token 0f', expiresAt: at + 60_000, now: at }))
        .expect(Locator.attr('data-fleet-join-loopback'))
        .toHaveText(/Only this machine can reach 127\.0\.0\.1.*notre config set fleet\.listen/u)
        .click(Locator.text('Done'))
        .resolve(Tick, HostsMessage.Ticked({ now: at + 1_000 }))
        .resolve(LoadHosts, HostsMessage.Failed({ message: 'stopped' }))
        .expectNone()
    }),
  )

  // Writing plugins rule 7: two Fleet panels keep their own open row, drafts and join command.
  it.effect('two instances keep their own open row and join command', () =>
    Effect.gen(function* () {
      const one = yield* HtmlScene.make(HostsPanelNoDeps, {})
      const two = yield* HtmlScene.make(HostsPanelNoDeps, {})
      for (const s of [one, two]) s.resolve(LoadHosts, HostsMessage.Seen({ hosts: roster, now: at })).resolve(LoadTitles, untitled)
      one
        .click(toggle('wsl-box'))
        .type(Locator.attr('data-fleet-note-input', 'wsl-box'), 'draft in one')
        .click(Locator.attr('data-fleet-add'))
        .resolve(LoadCandidates, HostsMessage.CandidatesSeen({ candidates: { candidates: [], notes: [] } }))
        .resolve(Enroll, HostsMessage.JoinShown({ command: join, expiresAt: at + 600_000, now: at }))
        .expect(Locator.attr('data-fleet-controls', 'wsl-box'))
        .toHaveCount(1)
      two
        .expect(Locator.attr('data-fleet-controls'))
        .toBeAbsent()
        .expect(Locator.attr('data-fleet-join'))
        .toBeAbsent()
        .click(toggle('wsl-box'))
        .expect(Locator.attr('data-fleet-note-input', 'wsl-box'))
        .toHaveValue('Windows; at most one suite')
      one.expect(Locator.attr('data-fleet-note-input', 'wsl-box')).toHaveValue('draft in one')
      one.click(Locator.text('Done')).resolve(Tick, HostsMessage.Ticked({ now: at + 1_000 }))
      for (const s of [one, two]) s.resolve(LoadHosts, HostsMessage.Failed({ message: 'stopped' })).expectNone()
    }),
  )
})

describe('fleet: the status bar count', () => {
  const chip = Locator.attr('data-fleet-chip', 'shown')

  it.effect('draws nothing with no host, then "connected/known · paused" that opens the Fleet panel', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FleetChipNoDeps, {})
      s.expectHas(PollHosts.make({ delayMillis: 0 }))
        .resolve(PollHosts, FleetChipMessage.Seen({ hosts: [] }))
        .expect(chip)
        .toBeAbsent()
        .expectExact(PollHosts.make({ delayMillis: 10_000 }))
        .resolve(PollHosts, FleetChipMessage.Seen({ hosts: roster }))
        .expect(chip)
        .toHaveText('2/3 hosts · 1 paused')
        .expect(chip)
        .toHaveAttribute('data-tip', 'cachyos · busy\nmac-mini · paused\nwsl-box · offline')
        .click(chip)
        .emitted(IslandEvents.OpenPanel({ kind: 'fleet.hosts', params: {} }))
        // A failed read retries later; a refused one stops asking.
        .resolve(PollHosts, FleetChipMessage.Failed({ blocked: false }))
        .expect(chip)
        .toBeAbsent()
        .expectExact(PollHosts.make({ delayMillis: 30_000 }))
        .resolve(PollHosts, FleetChipMessage.Failed({ blocked: true }))
        .expectNone()
    }),
  )
})
