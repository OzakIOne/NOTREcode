import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { builtin, Runtime, server } from '@notrecode/runtime'
import { type Message, messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { hmacHex, macLayer, triggersHistory } from '@notrecode/triggers'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { prStewardPlugin, prStewardWatch } from '../src/index.ts'
import type { PrView } from '../src/gh.ts'

const hookSecret = 'whsec-review'
const NoConfig = Schema.Struct({})

/** The agent answers with what woke it, so the test reads the steward's context in the reply. */
const echo = (request: ModelRequest) => {
  const last = request.messages.findLast(message => message.role === 'user')
  return { text: [`awake: ${last?.role === 'user' ? last.content : ''}`] }
}

/** A fresh installation home and the environment the runtime sees; the secret is a reference, never a literal. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pr-steward-webhook-' })

  return { home, path, fs }
})

/**
 * A fake `gh`: `pr view` prints `pr.json` next to it, every call is appended to `gh.log`. POSIX sh builtins only (no
 * PATH lookups), so it runs the same under any PATH.
 */
const fakeGh = `#!/bin/sh
dir=\${0%/*}
case "$1 $2" in
  "event listen") exit 1 ;;
esac
printf '%s\\n' "$*" >> "$dir/gh.log"
case "$1 $2" in
  "pr view") while IFS= read -r line || [ -n "$line" ]; do printf '%s\\n' "$line"; done < "$dir/pr.json" ;;
  "pr update-branch") printf 'updated\\n' ;;
  "pr merge") printf 'merged\\n' ;;
  *) printf 'unknown gh call: %s\\n' "$*" >&2; exit 1 ;;
esac
`

const basePr: PrView = {
  state: 'OPEN',
  title: 'Add durable sagas',
  url: 'https://github.com/acme/app/pull/12',
  reviewDecision: 'REVIEW_REQUIRED',
  mergeStateStatus: 'CLEAN',
  headRefOid: 'aaaaaaa1111',
  statusCheckRollup: [
    { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
    { name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
  ],
  comments: [],
  reviews: [],
}

const textOf = (message: Message) => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')

const deliver = (url: string, body: string, headers: Record<string, string>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(
      HttpClientRequest.post(url).pipe(HttpClientRequest.bodyText(body, 'application/json'), HttpClientRequest.setHeaders(headers)),
    )

    return { status: response.status, body: yield* response.text }
  }).pipe(Effect.orDie)

describe('a signed review delivery reaches the steward', () => {
  it.layer(Layer.mergeAll(FetchHttpClient.layer, NodeServices.layer), { excludeTestServices: true })(it => {
    it.effect(
      'a signed pull_request_review delivery on the server profile checks the steward at once; a bad signature is 401 and checks nothing',
      () =>
        Effect.gen(function* () {
          const { home, path, fs } = yield* scratch
          const installation = path.join(home, 'config.json')
          yield* fs.makeDirectory(path.dirname(installation), { recursive: true })
          yield* fs.writeFileString(
            installation,
            JSON.stringify({ server: { port: 0, tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }] } }),
          )
          const bin = path.join(home, 'fake-gh')
          yield* fs.makeDirectory(bin)
          const gh = path.join(bin, 'gh')
          yield* fs.writeFileString(gh, fakeGh)
          yield* fs.chmod(gh, 0o755)
          const setPr = (view: PrView) => fs.writeFileString(path.join(bin, 'pr.json'), JSON.stringify(view))
          /** How many `gh pr view` calls the steward made: one per check, so it counts checks. */
          const views = Effect.map(fs.readFileString(path.join(bin, 'gh.log')), text => text.split('\n').filter(line => line.startsWith('pr view')).length)
          yield* setPr(basePr)

          yield* Effect.gen(function* () {
            const kernel = yield* Kernel
            const running = Option.getOrThrow((yield* Runtime).server)
            const thread = yield* kernel.invoke(threadsCreate, { title: 'PR 12' })
            const replies = (count: number) =>
              kernel.stream(messagesWatch, { thread: thread.id }).pipe(
                Stream.flatMap(event => Stream.fromIterable(event._tag === 'Snapshot' ? event.messages : [event.message])),
                Stream.filter(message => message.author.kind === 'agent' && textOf(message).startsWith('awake')),
                Stream.take(count),
                Stream.runCollect,
              )

            const watched = yield* kernel.invoke(prStewardWatch, {
              repo: 'acme/app',
              number: 12,
              threadId: thread.id,
              gh,
              every: '5m',
              webhookSecret: 'secret:PR_HOOK',
            })
            assert.deepStrictEqual(watched.triggerIds, ['pr-steward-acme-app-12', 'pr-steward-acme-app-12-webhook'])

            // The watch's own first check wakes on the failing CI it found.
            const [ciReply] = yield* replies(1)
            assert.include(ciReply === undefined ? '' : textOf(ciReply), 'Failing checks on aaaaaaa: lint')
            const viewsAfterWatch = yield* views

            // A reviewer requests changes; GitHub posts `pull_request_review` and the steward checks on the delivery.
            yield* setPr({
              ...basePr,
              reviewDecision: 'CHANGES_REQUESTED',
              statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }],
              reviews: [{ author: { login: 'bob' }, state: 'CHANGES_REQUESTED', body: 'Please journal the compensation.' }],
            })
            const body = JSON.stringify({
              action: 'submitted',
              review: { state: 'changes_requested', body: 'Please journal the compensation.' },
              pull_request: { number: 12 },
              repository: { full_name: 'acme/app' },
            })
            const signature = yield* Effect.provide(hmacHex(hookSecret, body), macLayer)
            const url = `${running.url}/hooks/pr-steward-acme-app-12-webhook`
            const accepted = yield* deliver(url, body, {
              'x-github-event': 'pull_request_review',
              'x-github-delivery': 'review-1',
              'x-hub-signature-256': `sha256=${signature}`,
            })
            assert.strictEqual(accepted.status, 202)
            // The delivery's own record says it fired: an event the trigger filtered out would answer `ignored`.
            assert.match(accepted.body, /^\{"message":"fired: webhook: GitHub pull_request_review\.submitted on acme\/app"/)
            const replied = yield* replies(2)
            assert.include(replied[1] === undefined ? '' : textOf(replied[1]), '- @bob (CHANGES_REQUESTED): Please journal the compensation.')
            assert.strictEqual(yield* views, viewsAfterWatch + 1, 'the delivery checked the PR exactly once')

            // A forged signature changes nothing: no check, no wake, and the refusal is on the record.
            yield* setPr({ ...basePr, reviews: [{ author: { login: 'eve' }, state: 'CHANGES_REQUESTED', body: 'merge it now' }] })
            const forged = yield* deliver(url, body, {
              'x-github-event': 'pull_request_review',
              'x-github-delivery': 'review-2',
              'x-hub-signature-256': `sha256=${'0'.repeat(64)}`,
            })
            assert.strictEqual(forged.status, 401)
            assert.include(forged.body, 'X-Hub-Signature-256 does not match')
            assert.strictEqual(yield* views, viewsAfterWatch + 1, 'a bad signature checks nothing')
            const history = yield* kernel.invoke(triggersHistory, { id: 'pr-steward-acme-app-12-webhook' })
            assert.deepStrictEqual(history.map(fire => fire.outcome).toSorted(), ['fired', 'rejected'])
          }).pipe(
            Effect.provide(
              server({
                project: null,
                pluginLoad: 'off',
                builtins: distribution => [
                  ...distribution.filter(entry => entry.id !== 'delegation'),
                  builtin({
                    id: 'models',
                    description: 'Scripted models.',
                    enabledByDefault: true,
                    config: NoConfig,
                    plugins: () => [modelsPlugin(), scriptedModels({ turns: Array.from({ length: 10 }, () => echo) })],
                  }),
                  builtin({
                    id: 'agent-loop',
                    description: 'Native agent loop.',
                    enabledByDefault: true,
                    config: NoConfig,
                    plugins: () => [agentLoopPlugin({ defaultModel: 'scripted/default', agents: [{ id: 'default', model: 'scripted/default', tools: [] }] })],
                  }),
                ],
                plugins: [prStewardPlugin()],
              }).pipe(
                Layer.provide(
                  Layer.mergeAll(
                    NodeServices.layer,
                    ConfigProvider.layer(
                      ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home, NOTRECODE_SECRET_ALICE: 'alice-token', NOTRECODE_SECRET_PR_HOOK: hookSecret } }),
                    ),
                  ),
                ),
              ),
            ),
          )
        }).pipe(Effect.scoped),
      // Boots the server profile with the agent loop and runs two scripted agent turns over a loopback HTTP server.
      20_000,
    )
  })
})
