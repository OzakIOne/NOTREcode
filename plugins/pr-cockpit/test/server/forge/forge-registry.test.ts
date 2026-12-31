import '../../support/no-network.ts'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Ref } from 'effect'
import { ForgeHost } from '../../../src/domain/forge-repository.ts'
import { makeLazyForgeRegistry } from '../../../src/server/forge/forge-registry.ts'
import type { ForgeStrategy } from '../../../src/forge/forge.ts'
import { makeInMemoryForgeStrategy } from '../../support/in-memory-forge-strategy.ts'

describe('makeLazyForgeRegistry', () => {
  it.effect('reads its hosts on every call, so a host that appears is seen and one that disappears is no longer served', () =>
    Effect.gen(function* () {
      const github = makeInMemoryForgeStrategy({ host: 'github.com', sshOnlyHosts: ['ssh.github.com'], viewer: 'ada' }).strategy
      const enterprise = makeInMemoryForgeStrategy({ host: 'github.example.com', viewer: 'ada' }).strategy
      const current = yield* Ref.make<ReadonlyArray<ForgeStrategy>>([github])
      const registry = makeLazyForgeRegistry(Ref.get(current))

      expect(Option.getOrNull(yield* registry.strategyFor(ForgeHost.make('github.com')))).toBe(github)
      expect(Option.getOrNull(yield* registry.strategyForSshHost(ForgeHost.make('ssh.github.com')))).toBe(github)
      expect(Option.isNone(yield* registry.strategyFor(ForgeHost.make('github.example.com')))).toBe(true)

      yield* Ref.set(current, [github, enterprise])
      expect(Option.getOrNull(yield* registry.strategyFor(ForgeHost.make('github.example.com')))).toBe(enterprise)
      expect(yield* registry.strategies).toEqual([github, enterprise])

      yield* Ref.set(current, [enterprise])
      expect(Option.isNone(yield* registry.strategyFor(ForgeHost.make('github.com')))).toBe(true)
      expect(Option.isNone(yield* registry.strategyForSshHost(ForgeHost.make('ssh.github.com')))).toBe(true)
    }),
  )
})
