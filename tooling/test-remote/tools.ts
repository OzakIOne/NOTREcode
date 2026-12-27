import { Effect, Path } from 'effect'

const quotedPath = /['"`]([\w@./-]+\.(?:tsx?|sh))['"`]/gu
const testPlace = /(?:^|\/)tests?\/|^verification\//u

/**
 * Which test files start a program whose version changes their result. A trace of a test says that it started a child and not
 * which, so this reads the word in the file and in the test helpers it names. A test that reaches the program through product
 * code alone is not found: following that code too names 1,877 of the 4,660 test files, against 416 (2026-12-26).
 */
export class Tools {
  /** The programs compared between the machine that sends a run and each host. host.sh's `status` says the version of each. */
  static readonly compared: ReadonlyArray<string> = ['jj']

  static readonly versionIn = (text: string): string | undefined => /\d+\.\d+\.\d+/u.exec(text)?.[0]

  static readonly filesNaming = Effect.fn('test-remote.filesNaming')(function* <E, R>(input: {
    readonly tool: string
    readonly files: ReadonlyArray<string>
    readonly read: (file: string) => Effect.Effect<string, E, R>
  }) {
    const path = yield* Path.Path
    const word = new RegExp(`(?<![\\w-])${input.tool}(?!\\w)`, 'u')
    const naming = new Set<string>()
    const loadedBy = new Map<string, Array<string>>()
    const seen = new Set(input.files)
    for (let wave = [...seen]; wave.length > 0;) {
      const texts = yield* Effect.forEach(wave, file => Effect.map(input.read(file), text => ({ file, text })), { concurrency: 16 })
      const next = new Set<string>()
      for (const { file, text } of texts) {
        if (word.test(text)) naming.add(file)
        for (const [, named = ''] of text.matchAll(quotedPath)) {
          const helper = path.join(path.dirname(file), named)
          if (!testPlace.test(helper)) continue
          loadedBy.set(helper, [...(loadedBy.get(helper) ?? []), file])
          if (!seen.has(helper)) next.add(helper)
        }
      }
      for (const file of next) seen.add(file)
      wave = [...next]
    }
    // A Set also visits what is added while it is read, so this follows every loader of a loader once.
    for (const file of naming) for (const loader of loadedBy.get(file) ?? []) naming.add(loader)

    return input.files.filter(file => naming.has(file))
  })
}
