import { describe, expect, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { platform, sessionViteCacheDir } from '../src/session.ts'

describe('browser test sessions', () => {
  it.effect('keep their prebundled dependencies inside their own temp directory', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const first = sessionViteCacheDir({ path, scratch: '/tmp/notrecode-web-a' })
      const second = sessionViteCacheDir({ path, scratch: '/tmp/notrecode-web-b' })
      expect(path.relative('/tmp/notrecode-web-a', first).startsWith('..')).toBe(false)
      expect(path.isAbsolute(first)).toBe(true)
      expect(first).not.toBe(second)
    }).pipe(Effect.provide(platform)),
  )
})
