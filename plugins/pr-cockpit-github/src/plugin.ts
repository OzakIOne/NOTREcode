import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { ForgeHost } from '@notrecode/pr-cockpit/domain/forge-repository'
import { type ForgeStrategy, registerForge } from '@notrecode/pr-cockpit/forge'
import { readGhAuthToken } from './gh-auth-token.ts'
import { makeGitHubHttpPort } from './github-http-port.ts'
import { makeGitHubImageDownload } from './github-image-download.ts'
import { makeGitHubStrategy } from './github-strategy.ts'

const globalFetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init)

export interface PrCockpitGitHubOptions {
  readonly fetch?: typeof globalThis.fetch
}

const gitHubForgeStrategy = Effect.fn('github forge strategy')(function* (
  options: PrCockpitGitHubOptions = {},
): Effect.fn.Return<ForgeStrategy, never, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const fetch = options.fetch ?? globalFetch
  const host = ForgeHost.make('github.com')
  const port = yield* makeGitHubHttpPort({ host, fetch, readToken: readGhAuthToken(spawner, host) })

  return yield* makeGitHubStrategy(port, yield* makeGitHubImageDownload({ fetch }))
})

export const prCockpitGitHubPlugin = (options: PrCockpitGitHubOptions = {}) =>
  definePlugin({
    id: 'pr-cockpit-github',
    version: '0.1.0',
    operations: [],
    setup: Effect.gen(function* () {
      const strategy = yield* gitHubForgeStrategy(options)

      return registerForge(strategy)
    }),
  })
