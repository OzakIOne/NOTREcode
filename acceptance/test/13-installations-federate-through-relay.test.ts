import { assert, describe, it } from '@effect/vitest'
import { Effect, Path, Schema } from 'effect'
import { repoRoot, spawnLongRunning } from './support/processes.ts'
import { buildCli, freePort, installation, maoOk, platform } from './support/installation.ts'

const Created = Schema.Struct({ did: Schema.String })
const MessagePage = Schema.Struct({ messages: Schema.Array(Schema.Struct({ seq: Schema.Number, author: Schema.Struct({ id: Schema.String }) })) })

const tokenB = 'installation-b-token'
const secretB = { NOTRECODE_SECRET_B: tokenB }

/**
 * VT8 / TR1: two installations, neither reachable at a public URL. B runs `mao serve` and holds a connection to a relay;
 * A never serves at all. Everything A sends to B — pairing, then federation calls — goes through the relay.
 */
describe('criterion 13: two installations without a public URL federate through an end-to-end encrypted relay', () => {
  it.live(
    'a standalone relay, B on `mao serve` publishing its relays:// URL, A pairing with `mao relay pair`, then sending to and reading B`s thread',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const root = yield* repoRoot
        const cli = yield* buildCli
        const a = yield* installation()
        const b = yield* installation()
        const relayPort = yield* freePort
        const relay = yield* spawnLongRunning('node', [path.join(root, 'plugins/relay/src/node.ts')], {
          cwd: root,
          env: { NOTRECODE_RELAY_HOST: '127.0.0.1', NOTRECODE_RELAY_PORT: String(relayPort) },
        })
        yield* relay.waitFor(/^READY /)
        const relayUrl = `ws://127.0.0.1:${relayPort}`

        // B: the transport on loopback only (nobody dials it), the relay on, and a participant to grant as.
        const portB = yield* freePort
        const owner = { id: 'owner', kind: 'human' as const }
        const relayOn = { relay: { enabled: true, config: { url: relayUrl } } }
        const configB = (federation: { readonly federation?: { readonly enabled: boolean; readonly publicUrl: string } }) => ({
          server: { host: '127.0.0.1', port: portB, tokens: [{ token: 'secret:B', participant: owner }] },
          participant: owner,
          plugins: { builtin: relayOn },
          ...federation,
        })
        yield* b.writeConfig(configB({}))
        const status = yield* maoOk(cli, b, ['relay', 'status'], secretB)
        const peerUrl = /peer url\s+(\S+)/u.exec(status.stdout)?.[1] ?? ''
        assert.match(peerUrl, /^relay:\/\/127\.0\.0\.1:\d+\/v1\/rendezvous\/[A-Za-z0-9_-]+\/did:key:z/u)
        // B publishes its relay URL as its federation address: invitations and host records carry it.
        yield* b.writeConfig(configB({ federation: { enabled: true, publicUrl: peerUrl } }))
        const servedB = yield* spawnLongRunning('node', [cli, 'serve'], { cwd: b.project, env: { ...b.env, ...secretB } })
        yield* servedB.waitFor(/^http:\/\//)

        // A: federation and the relay on, no relay URL of its own, and no `mao serve`.
        const portA = yield* freePort
        yield* a.writeConfig({
          server: { host: '127.0.0.1', port: portA },
          federation: { enabled: true, publicUrl: `http://127.0.0.1:${portA}` },
          plugins: { builtin: { relay: { enabled: true } } },
        })
        const created = yield* maoOk(cli, a, ['op', 'run', 'identities.ensure', '{"name":"alice"}'])
        const alice = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(created.stdout.trim())
        yield* a.writeConfig({
          server: { host: '127.0.0.1', port: portA },
          federation: { enabled: true, publicUrl: `http://127.0.0.1:${portA}` },
          plugins: { builtin: { relay: { enabled: true } } },
          participant: { id: alice.did, kind: 'human' },
        })

        // Pairing: B mints a peer link, A proves its installation key through the relay (B's `mao serve` answers).
        const pairing = yield* maoOk(cli, b, ['devices', 'pair', '--peer', '--json'], secretB)
        const link = /"link":\s*"([^"]+)"/u.exec(pairing.stdout)?.[1] ?? ''
        const paired = yield* maoOk(cli, a, ['relay', 'pair', '--link', link, '--name', 'laptop-a'])
        assert.include(paired.stdout, peerUrl)
        assert.include((yield* maoOk(cli, b, ['devices', 'list'], secretB)).stdout, '  name      laptop-a\n')

        // Sharing as usual: B's invitation names its relays:// URL, A accepts it.
        const thread = (yield* maoOk(cli, b, ['threads', 'new', 'behind two NATs'], secretB)).stdout.trim().split('\n')[0] ?? ''
        const invitation = (yield* maoOk(cli, b, ['share', thread, '--with', alice.did], secretB)).stdout.trim().split('\n')[0] ?? ''
        assert.include(invitation, peerUrl, 'the invitation carries the relay URL, not an address')
        const identityB = /did:key:(z[1-9A-HJ-NP-Za-km-z]+)$/u.exec(peerUrl)?.[1] ?? ''
        const resource = `mao://${identityB}/thread/${thread}`
        const accept = yield* spawnLongRunning('node', [cli, 'accept', invitation], { cwd: a.project, env: a.env })
        assert.strictEqual(yield* accept.waitFor(/^mao:\/\//u), resource)
        const exitCode = yield* accept.exitCode.pipe(
          Effect.timeoutOrElse({ duration: '5 seconds', orElse: () => Effect.fail(new Error('mao accept printed its answer but did not exit')) }),
        )
        assert.strictEqual(exitCode, 0)

        // A, with no route to B but the relay, writes to and reads B's thread; B is the single writer.
        const sent = yield* maoOk(cli, a, [
          'op',
          'run',
          'messages.send',
          JSON.stringify({ thread: resource, parts: [{ _tag: 'Text', text: 'sent from A through the relay' }] }),
        ])
        assert.include(sent.stdout, '"seq": 1')
        assert.include(sent.stdout, alice.did, 'provenance names alice at B')
        const read = yield* maoOk(cli, a, ['op', 'run', 'messages.list', JSON.stringify({ thread: resource })])
        const page = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(MessagePage))(read.stdout.trim())
        assert.deepStrictEqual(
          page.messages.map(message => [message.seq, message.author.id]),
          [[1, alice.did]],
        )
        const readByB = yield* maoOk(cli, b, ['op', 'run', 'messages.list', JSON.stringify({ thread: resource })], secretB)
        assert.include(readByB.stdout, 'sent from A through the relay', "the message lives in B's database")
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // A relay process, a `mao serve`, a CLI build, about a dozen short CLI calls on two homes and a handshake per call.
    90_000,
  )
})
