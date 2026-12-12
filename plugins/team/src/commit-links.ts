import { ResourceIds } from '@maocode/federation/contracts'
import { contribute, Kernel, whenLoaded } from '@maocode/kernel'
import { resolveSetting } from '@maocode/runtime-contracts/config-resolve'
import { workspacesIntegrate, workspacesSnapshot } from '@maocode/workspace-jj/contracts'
import { Config, Effect, Option, Schema } from 'effect'
import { commitTrailersSetting, noTrailersEnv, noTrailersRequested, threadTrailerKey } from './settings.ts'

/**
 * The commit link: every commit an agent makes through a workspace snapshot or an integrate carries
 * `Maocode-Thread: mao://<owner key>/thread/<id>`, so a pushed commit names the thread that made it without any server.
 * The setting `team.commitTrailers` (on by default) is switchable per installation, project and thread, and
 * `NOTRECODE_NO_TRAILERS=1` turns it off for one shell: off means no trailer at all.
 *
 * The trailer rides the `trailers` input `@maocode/workspace-jj` already takes, so this plugin never writes a
 * description itself. Stamping is idempotent: `withTrailers` replaces a line with the same key, so a second integrate
 * over the same revision rewrites nothing.
 */

interface Trailered {
  readonly thread: string
  readonly trailers?: ReadonlyArray<{ readonly key: string; readonly value: string }> | undefined
}

export class CommitLinks {
  /** True when this call should stamp: the env var wins over every layer, then the resolved setting, then the default. */
  static readonly enabled = (options: { readonly threadId: string }): Effect.Effect<boolean, never, Kernel> =>
    Effect.gen(function* () {
      // An unreadable environment (no provider, a malformed value) leaves the setting in charge: the flag is a switch,
      // not a configuration source of its own.
      const fromEnv = yield* Config.option(Config.String(noTrailersEnv)).pipe(Effect.catchTag('ConfigError', () => Effect.succeed(Option.none<string>())))
      if (Option.isSome(fromEnv) && noTrailersRequested(fromEnv.value)) return false
      const resolved = yield* resolveSetting({ key: commitTrailersSetting, threadId: options.threadId, schema: Schema.Boolean })
      return Option.getOrElse(resolved, () => true)
    })

  /** The trailer for one thread, replacing a `Maocode-Thread` trailer the caller passed: the thread's own link wins. */
  static readonly withTrailer = <I extends Trailered>(options: { readonly input: I; readonly owner: string }): I => {
    const link = ResourceIds.of({ owner: options.owner, thread: options.input.thread })
    const others = (options.input.trailers ?? []).filter(trailer => trailer.key.toLowerCase() !== threadTrailerKey.toLowerCase())
    return { ...options.input, trailers: [...others, { key: threadTrailerKey, value: link }] }
  }

  /**
   * The two prepare steps, one per operation that writes a commit description. `whenLoaded` keeps them inert when
   * `@maocode/workspace-jj` is not loaded: an installation that lands no workspace pays nothing.
   */
  static readonly contributions = (options: { readonly owner: string }) => {
    const prepare = <I extends Trailered>(input: I) =>
      Effect.map(CommitLinks.enabled({ threadId: input.thread }), enabled => (enabled ? CommitLinks.withTrailer({ input, owner: options.owner }) : input))
    return [
      whenLoaded(contribute(workspacesSnapshot).prepare({ name: 'thread-link', map: prepare })),
      whenLoaded(contribute(workspacesIntegrate).prepare({ name: 'thread-link', map: prepare })),
    ]
  }
}
