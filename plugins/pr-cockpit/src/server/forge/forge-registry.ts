import { Context, Effect, Option } from 'effect'
import type { ForgeHost } from '../../domain/forge-repository.ts'
import type { ForgeStrategy } from '../../forge/forge.ts'
import { CodeHostGuidance } from './code-host-guidance.ts'

export interface ForgeRegistryShape {
  readonly strategyFor: (host: ForgeHost) => Effect.Effect<Option.Option<ForgeStrategy>>
  readonly strategyForSshHost: (host: ForgeHost) => Effect.Effect<Option.Option<ForgeStrategy>>
  readonly strategies: Effect.Effect<ReadonlyArray<ForgeStrategy>>
  readonly noCodeHostMessage: Effect.Effect<string>
}

export class ForgeRegistry extends Context.Service<ForgeRegistry, ForgeRegistryShape>()('pr-cockpit/server/forge/ForgeRegistry') {}

export class ForgeStrategies {
  static readonly forHost = (strategies: ReadonlyArray<ForgeStrategy>, host: ForgeHost): Option.Option<ForgeStrategy> =>
    Option.fromNullishOr(new Map(strategies.map(strategy => [strategy.host, strategy])).get(host))

  static readonly forSshHost = (strategies: ReadonlyArray<ForgeStrategy>, host: ForgeHost): Option.Option<ForgeStrategy> =>
    Option.fromNullishOr(
      new Map(strategies.flatMap(strategy => [strategy.host, ...strategy.sshOnlyHosts].map(sshHost => [sshHost, strategy] as const))).get(host),
    )
}

export const makeLazyForgeRegistry = (
  read: Effect.Effect<ReadonlyArray<ForgeStrategy>>,
  noCodeHostMessage: Effect.Effect<string> = Effect.succeed(CodeHostGuidance.genericMessage),
): ForgeRegistryShape =>
  ForgeRegistry.of({
    strategyFor: host => Effect.map(read, strategies => ForgeStrategies.forHost(strategies, host)),
    strategyForSshHost: host => Effect.map(read, strategies => ForgeStrategies.forSshHost(strategies, host)),
    strategies: read,
    noCodeHostMessage,
  })

export const makeForgeRegistry = (strategies: ReadonlyArray<ForgeStrategy>): ForgeRegistryShape => makeLazyForgeRegistry(Effect.succeed(strategies))
