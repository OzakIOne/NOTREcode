import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { assert } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { artifactsPlugin } from '@notrecode/artifacts'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { contribute } from '@notrecode/kernel/contribution'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { makeMembersPlugin } from '@notrecode/members'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Effect, Exit, FileSystem, Layer, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer, HttpServerRequest, type HttpServerResponse } from 'effect/http'
import { tweetContextPlugin, type TweetContextOptions } from '../src/index.ts'

/** A scratch directory (the workspace, the artifact store, the database), removed with the test scope. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-tweet-context-test-' })
  yield* fs.makeDirectory(path.join(dir, 'workspace'))

  return { dir, file: (...parts: ReadonlyArray<string>) => path.join(dir, ...parts) }
})
export type Scratch = Effect.Success<typeof scratch>

/**
 * A real HTTP server on a loopback port standing in for api.fxtwitter.com, pbs.twimg.com and video.twimg.com: a request
 * for `https://<host>/<path>` arrives as `/<host>/<path>`. `received` keeps every path in order.
 */
export const mediaHosts = (respond: (input: { readonly host: string; readonly path: string }) => Effect.Effect<HttpServerResponse.HttpServerResponse>) =>
  Effect.gen(function* () {
    const received: Array<string> = []
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const url = new URL(request.url, 'http://local')
          received.push(url.pathname)
          const [, host = '', ...rest] = url.pathname.split('/')
          return yield* respond({ host, path: `/${rest.join('/')}` })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    /** The platform fetch client, every request sent to the stub instead of the public host it names. */
    const http = Layer.effect(
      HttpClient.HttpClient,
      Effect.map(HttpClient.HttpClient, client =>
        client.pipe(
          HttpClient.mapRequest(request => {
            const url = new URL(request.url)
            return HttpClientRequest.setUrl(request, `${baseUrl}/${url.hostname}${url.pathname}`)
          }),
        ),
      ),
    ).pipe(Layer.provide(FetchHttpClient.layer))
    return { baseUrl, received, http }
  })

/**
 * A kernel with the artifacts store, a `workspace.root` answering the scratch directory, and this plugin. `members` adds
 * the members plugin (with `root` as the owner) and the in-process event bus it needs, for the one test that asks whether
 * a role's right is checked before a download starts.
 */
export const tweetKernel = (input: { readonly scratch: Scratch; readonly plugin?: TweetContextOptions; readonly members?: boolean }) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: input.scratch.file('notre.db') })))
    const workspace = definePlugin({
      id: 'test-workspace',
      version: '0.0.0',
      operations: [workspaceRoot],
      setup: Effect.succeed([contribute(workspaceRoot).impl({ name: 'scratch', run: () => Effect.succeed({ root: input.scratch.file('workspace') }) })]),
    })
    const plugins = [
      workspace,
      artifactsPlugin({ root: input.scratch.file('artifacts'), baseDir: input.scratch.dir, expose: false }),
      tweetContextPlugin({ expose: false, ...input.plugin }),
      ...(input.members === true ? [makeMembersPlugin({ owners: ['root'] })] : []),
    ]
    const kernel = yield* makeKernelWithBus(plugins).pipe(Effect.provideContext(context))
    // A plugin whose setup failed is excluded silently; its operations then answer "not registered", so say why here.
    const info = yield* kernel.generation
    assert.isEmpty(
      info.diagnostics.filter(line => line.includes('tweet-context')),
      info.diagnostics.join('\n'),
    )

    return kernel
  })

export const asAgent = withInvocation({
  participant: { id: 'agent-1', kind: 'agent' } satisfies Participant,
  scope: { thread: 'thread-1' },
  correlationId: 'test',
})

export const failureOf = <A, E>(exit: Exit.Exit<A, E>): E => {
  if (Exit.isSuccess(exit)) throw new Error('expected a failure')
  const reason = exit.cause.reasons.find(each => each._tag === 'Fail')
  if (reason?._tag !== 'Fail') throw new Error('expected a typed failure')
  return reason.error
}

/** Run ffmpeg to build a local fixture (a lavfi source, never a network input). */
export const ffmpegFixture = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const exitCode = yield* spawner.exitCode(ChildProcess.make('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], { stdin: 'ignore' }))
    if (exitCode !== 0) return yield* Effect.die(new Error(`ffmpeg could not create the fixture (exit ${String(exitCode)}).`))
  })

export const isJpeg = (data: Uint8Array) => data[0] === 0xff && data[1] === 0xd8
