import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { PageMeta } from '../src/scratch/page-meta.ts'
import { Remote } from '../src/scratch/remote.ts'
import { parse } from '../src/scratch/usage.ts'

/**
 * `--url` drives an already-running `mao serve` on another machine: the flags decide which commands may take it, the
 * probe decides where the page comes from, and the token is a `secret:ALIAS` reference that never reaches the command
 * line or the output.
 */

const usage = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const result = yield* Effect.result(parse(args))
    if (result._tag === 'Success') throw new Error(`expected ${args.join(' ')} to be refused`)
    if (result.failure._tag !== 'UsageError') throw new Error(`expected a UsageError, got ${result.failure._tag}`)
    return result.failure
  }).pipe(Effect.provide(NodeServices.layer))

const env = (variables: Readonly<Record<string, string>>) => ({ ...variables })

describe('--url flag parsing', () => {
  it.effect('shot and smoke accept --url and --token', () =>
    Effect.gen(function* () {
      const shot = yield* parse(['shot', '--url', 'http://100.64.0.5:3080', '--token', 'secret:REMOTE', '--name', 'remote-check', '--expect', 'remote check'])
      expect(shot.command).toBe('shot')
      expect(shot.flags.get('--url')).toBe('http://100.64.0.5:3080')
      expect(shot.flags.get('--token')).toBe('secret:REMOTE')

      const smoke = yield* parse(['smoke', '--url', 'http://100.64.0.5:3080', '--token', 'secret:REMOTE'])
      expect(smoke.command).toBe('smoke')
      expect(smoke.flags.get('--url')).toBe('http://100.64.0.5:3080')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('shot --feature takes --url too, so a feature reach can be walked against a remote installation', () =>
    Effect.gen(function* () {
      const parsed = yield* parse(['shot', '--feature', 'backlog/board', '--url', 'http://100.64.0.5:3080', '--token', 'secret:REMOTE'])
      expect([parsed.command, parsed.flags.get('--feature')]).toEqual(['shot', 'backlog/board'])
      expect(parsed.flags.get('--url')).toBe('http://100.64.0.5:3080')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('every local-only command refuses --url with a hint that says what to use instead', () =>
    Effect.gen(function* () {
      for (const command of ['up', 'down', 'doctor', 'mao', 'map', 'processes']) {
        const args = command === 'mao' ? ['mao', '--url', 'http://127.0.0.1:1', '--', 'status'] : [command, '--url', 'http://127.0.0.1:1']
        const failure = yield* usage(args)
        expect(failure.message).toBe(`${command} only applies to a local scratch instance, so it refuses --url`)
        expect(failure.hint).toContain('shot')
        expect(failure.hint).toContain('smoke')
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('--token without --url is refused: a local instance needs none, so the flag is a mistake', () =>
    Effect.gen(function* () {
      const failure = yield* usage(['shot', '--dir', '/tmp/x', '--name', 'n', '--token', 'secret:REMOTE'])
      expect(failure.message).toContain('--token only authenticates a remote installation')
      expect(failure.hint).toContain('--url')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('--url and --token values', () => {
  it.effect('reads the token from NOTRECODE_SECRET_<ALIAS> and keeps it redacted', () =>
    Effect.gen(function* () {
      const token = yield* Remote.resolveToken({ flag: 'secret:Remote_Mac', env: env({ NOTRECODE_SECRET_REMOTE_MAC: 'tok-123' }) })
      expect(Remote.tokenVariable('Remote_Mac')).toBe('NOTRECODE_SECRET_REMOTE_MAC')
      expect(String(token.pipe((value: { readonly value: unknown }) => value))).not.toContain('tok-123')
      expect(JSON.stringify(token)).not.toContain('tok-123')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses a literal token, a missing variable and an empty alias, each naming the fix', () =>
    Effect.gen(function* () {
      const literal = yield* Effect.result(Remote.resolveToken({ flag: 'tok-123', env: {} }))
      expect(literal._tag).toBe('Failure')
      if (literal._tag === 'Failure') {
        expect(literal.failure._tag).toBe('UsageError')
        expect(literal.failure.message).toContain('not the token itself')
        expect(literal.failure.message).not.toContain('tok-123')
        expect(literal.failure.hint).toContain('secret:ALIAS')
      }

      const missing = yield* Effect.result(Remote.resolveToken({ flag: 'secret:REMOTE', env: {} }))
      expect(missing._tag).toBe('Failure')
      if (missing._tag === 'Failure') {
        expect(missing.failure.message).toContain('NOTRECODE_SECRET_REMOTE, which is not set')
        expect(missing.failure.hint).toContain('export NOTRECODE_SECRET_REMOTE=')
      }

      const empty = yield* Effect.result(Remote.resolveToken({ flag: 'secret:', env: {} }))
      expect(empty._tag).toBe('Failure')
      if (empty._tag === 'Failure') expect(empty.failure.hint).toContain('secret:ALIAS')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('normalizes a URL, refusing an empty value, a non-URL and a non-http(s) scheme', () =>
    Effect.gen(function* () {
      expect(yield* Remote.normalizeUrl('http://100.64.0.5:3080/')).toBe('http://100.64.0.5:3080')
      expect(Remote.wsUrlOf('https://box.tail1.ts.net')).toBe('wss://box.tail1.ts.net')
      for (const bad of ['', 'not a url', 'ftp://box']) {
        const result = yield* Effect.result(Remote.normalizeUrl(bad))
        expect(result._tag).toBe('Failure')
        if (result._tag === 'Failure') expect(result.failure.hint).toContain('mao serve')
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('what a --url serves', () => {
  it('tells a web app from a transport, and reads the page’s own connection', () => {
    const app = Remote.classify({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<html><head><meta name="maocode-ws" content="ws://10.0.0.5:3080"><meta name="maocode-token" content="page-tok"></head></html>',
    })
    expect(app).toEqual({ kind: 'page', wsUrl: 'ws://10.0.0.5:3080', token: 'page-tok' })

    // A built page behind a proxy: no meta tags, so the token injects them.
    const bare = Remote.classify({ status: 200, contentType: 'text/html', body: '<html><head></head><body></body></html>' })
    expect(bare).toEqual({ kind: 'page', wsUrl: undefined, token: undefined })

    // What `mao serve` itself answers: no page at all.
    expect(Remote.classify({ status: 404, contentType: 'application/json', body: '{"_tag":"NotFound"}' })).toEqual({ kind: 'transport' })
  })

  it('takes the transport of a served page that declares none, instead of opening its sign-in screen', () => {
    // `mao serve` answers `/` with the web app built in and the `maocode-served` marker, which sends the page to its own
    // origin and a login session. A capture has no session: it must reach that installation through the transport it was
    // given, so the served marker alone does not make a page one to open as its own app.
    const served = Remote.classify({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<html><head><meta name="maocode-served" content="1"><title>maocode</title></head><body><div id="app"></div></body></html>',
    })
    expect(served).toEqual({ kind: 'transport' })
  })

  it('still opens a page that carries its own transport, marker or not', () => {
    const marked = Remote.classify({
      status: 200,
      contentType: 'text/html',
      body: '<html><head><meta name="maocode-served" content="1"><meta name="maocode-ws" content="ws://10.0.0.5:3080"><meta name="maocode-token" content="page-tok"></head></html>',
    })
    expect(marked).toEqual({ kind: 'page', wsUrl: 'ws://10.0.0.5:3080', token: 'page-tok' })
  })

  it('injects the three meta tags into a page that has none, and leaves a connected page alone', () => {
    const connection = { wsUrl: 'ws://10.0.0.5:3080', token: 'tok-123', serverUrl: 'http://10.0.0.5:3080' }
    const injected = PageMeta.injectConnectionMeta('<html><head><title>app</title></head><body></body></html>', connection)
    expect(PageMeta.readConnectionMeta(injected)).toEqual({ wsUrl: 'ws://10.0.0.5:3080', token: 'tok-123' })
    expect(injected).toContain('<meta name="maocode-server" content="http://10.0.0.5:3080">')

    const own = '<html><head><meta name="maocode-ws" content="ws://elsewhere:1"><meta name="maocode-token" content="own"></head></html>'
    expect(PageMeta.injectConnectionMeta(own, connection)).toBe(own)
  })

  it.effect('a page with its own transport needs no --token, and one without it does', () =>
    Effect.gen(function* () {
      const connected = yield* Remote.resolve({
        url: 'http://box:3080',
        tokenFlag: undefined,
        env: {},
        probe: Effect.succeed({ kind: 'page', wsUrl: 'ws://box:3080', token: 'page-token' }),
      })
      expect(connected.webUrl).toBe('http://box:3080')
      expect(connected.pageConnected).toBe(true)
      expect(connected.wsUrl).toBe('ws://box:3080')

      const bare = yield* Effect.result(
        Remote.resolve({ url: 'http://box:3080', tokenFlag: undefined, env: {}, probe: Effect.succeed({ kind: 'page', wsUrl: undefined, token: undefined }) }),
      )
      expect(bare._tag).toBe('Failure')
      if (bare._tag === 'Failure') {
        expect(bare.failure._tag).toBe('UsageError')
        expect(bare.failure.hint).toContain('--token secret:ALIAS')
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a transport-only remote requires a token, and the checked token never appears in the result', () =>
    Effect.gen(function* () {
      const refused = yield* Effect.result(
        Remote.resolve({ url: 'http://box:3080', tokenFlag: undefined, env: {}, probe: Effect.succeed({ kind: 'transport' }) }),
      )
      expect(refused._tag).toBe('Failure')
      if (refused._tag === 'Failure') expect(refused.failure.message).toContain('needs a token')

      let verified = false
      const target = yield* Remote.resolve({
        url: 'http://box:3080',
        tokenFlag: 'secret:REMOTE',
        env: env({ NOTRECODE_SECRET_REMOTE: 'tok-123' }),
        probe: Effect.succeed({ kind: 'transport' }),
        verify: Effect.sync(() => {
          verified = true
        }),
      })
      expect(verified).toBe(true)
      expect(target.webUrl).toBeUndefined()
      expect(target.wsUrl).toBe('ws://box:3080')
      expect(JSON.stringify(target)).not.toContain('tok-123')
      expect(String(target.token)).not.toContain('tok-123')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
