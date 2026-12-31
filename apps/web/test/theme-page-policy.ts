import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
// The production page policy is read from its source so this test sees the string the
// server sends (`pageSecurityHeaders`), never a copy that can drift.

export const themePagePolicy = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const routeSource = yield* fs.readFileString(
    path.join(import.meta.dirname, '..', '..', '..', 'packages', 'runtime-contracts', 'src', 'page-security-headers.ts'),
  )
  const block = /const pageSecurityHeaders = \{[\s\S]*?\} as const/u.exec(routeSource)?.[0] ?? ''
  const page = /'content-security-policy':\s*"([^"]+)"/u.exec(block)?.[1]
  if (page === undefined) return yield* Effect.die('page-security-headers.ts lost `pageSecurityHeaders`: update this test with its new home')

  return page
}).pipe(Effect.provide(NodeServices.layer))
