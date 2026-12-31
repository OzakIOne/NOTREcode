import { Effect } from 'effect'
import { Digest } from 'effect/crypto'
import { Voids } from '../cache/voids.ts'

/**
 * A unit red of the run after the push (main-check.ts --deferred-system) ends the stored pass of its file on every landing host (`tooling/cache/voids.ts`).
 * The void is written as a file into the store that host's gates read, over ssh and without a checkout there: a gate's
 * worktree may hold a tree older than this code. A void counts as written only when the host reads it back; until then
 * main-check keeps it and writes it again.
 */

interface PendingVoid {
  readonly host: string
  readonly file: string
  /** When the red was seen, in epoch milliseconds. */
  readonly at: number
}

/** The test files of vitest failure ids (`<file> > <suite> > <test>`). */
const filesOf = (reds: ReadonlyArray<string>) => [...new Set(reds.map(red => (red.split(' > ')[0] ?? red).trim()).filter(file => file !== ''))]

const parse = (text: string): ReadonlyArray<PendingVoid> =>
  text.split('\n').flatMap(line => {
    const [at = '', host = '', file = ''] = line.split('\t')
    return file === '' ? [] : [{ at: Number(at), host, file }]
  })

const format = (voids: ReadonlyArray<PendingVoid>) => voids.map(({ at, host, file }) => `${String(at)}\t${host}\t${file}\n`).join('')

/** What is owed now: the newest void per host and file, without those no stored pass is old enough to need. */
const owed = (input: { readonly voids: ReadonlyArray<PendingVoid>; readonly now: number }) => {
  const newest = new Map<string, PendingVoid>()
  for (const item of input.voids) {
    const key = `${item.host}\t${item.file}`
    if (!Voids.spent({ at: item.at, now: input.now }) && item.at >= (newest.get(key)?.at ?? 0)) newest.set(key, item)
  }

  return [...newest.values()]
}

/** `voids` less the ones written: a newer void of the same file, added meanwhile by another run, stays. */
const without = (voids: ReadonlyArray<PendingVoid>, written: ReadonlyArray<PendingVoid>) =>
  voids.filter(item => !written.some(done => done.host === item.host && done.file === item.file && done.at >= item.at))

/**
 * Run on the host after its lander.conf: the store is the one `land-git.sh` gives a gate. Reads `<path>\t<entry>` lines,
 * writes each through a temporary name and prints it as the disk now has it. The name is the shell's own: two hosts of the
 * queue may share one store, and with one name the second rename finds no file and its host reads as still owing.
 */
const script = [
  `[ -n "\${LANDER_CACHE_ENV:-}" ] && [ -f "$LANDER_CACHE_ENV" ] && . "$LANDER_CACHE_ENV"`,
  `D=\${NOTRECODE_CACHE_DIR:-$HOME/.cache/notrecode/task-cache}`,
  `mkdir -p "$D/${Voids.folder}" || exit 1`,
  `find "$D/${Voids.folder}" -type f -mtime +4 -delete`,
  `while IFS="$(printf '\\t')" read -r p j; do printf '%s\\n' "$j" >"$D/$p.$$.tmp" && mv -f "$D/$p.$$.tmp" "$D/$p" && cat "$D/$p"; done`,
].join('\n')

/** The lines `script` reads for these voids, and which of them its answer proves written. */
const linesOf = Effect.fn('main-check void lines')(function* (voids: ReadonlyArray<PendingVoid>) {
  const written = yield* Effect.forEach(voids, item =>
    Effect.map(Voids.entryOf(item), entry => ({ item, path: Voids.pathOf(entry), text: JSON.stringify(entry) })),
  )

  return {
    stdin: written.map(({ path, text }) => `${path}\t${text}\n`).join(''),
    unproven: (answer: string) => {
      const lines = new Set(answer.split('\n'))
      return written.filter(({ text }) => !lines.has(text)).map(({ item }) => item)
    },
  }
}, Effect.provide(Digest.layerWebCrypto))

export const PassVoids = { filesOf, parse, format, owed, without, script, linesOf } as const
