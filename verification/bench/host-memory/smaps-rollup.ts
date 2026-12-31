import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Clock, Console, Effect } from 'effect'
import { parseSmapsRollup } from '../../../tooling/fleet-lead/measure-scratch-memory.ts'

// node verification/bench/host-memory/smaps-rollup.ts
// One synthetic buffer per process. This measures decoding and parsing only. Opening procfs files
// and walking Linux page tables can dominate a real poll and are outside this measurement.
const fixture = (count: number) => {
  const encoder = new TextEncoder()
  return Array.from({ length: count }, (_, index) => {
    const privateKb = 1024 + index
    // Each group of four processes maps the same 4096 KiB alongside its private pages.
    return encoder.encode(
      [
        '00400000-7fffffffe000 ---p 00000000 00:00 0 [rollup]',
        `Rss: ${privateKb + 4096} kB`,
        `Pss: ${privateKb + 1024} kB`,
        `Pss_Anon: ${privateKb} kB`,
        'Pss_File: 1024 kB',
        'Pss_Shmem: 0 kB',
        'Shared_Clean: 4096 kB',
        `Private_Dirty: ${privateKb} kB`,
        'Swap: 0 kB',
        '',
      ].join('\n'),
    )
  })
}

export const scanRollups = (rows: ReadonlyArray<Uint8Array>) => {
  const decoder = new TextDecoder()
  let knownPssBytes = 0
  let unknown = 0
  for (const row of rows) {
    const { pssBytes } = parseSmapsRollup(decoder.decode(row))
    if (pssBytes === null) unknown++
    else knownPssBytes += pssBytes
  }
  return { processes: rows.length, knownPssBytes, unknown }
}

const benchmark = Effect.gen(function* () {
  for (const count of [100, 1000, 5000]) {
    const rows = fixture(count)
    const totals = scanRollups(rows)
    const samplesMs: number[] = []
    for (let round = 0; round < 11; round++) {
      const start = yield* Clock.currentTimeNanos
      const sample = scanRollups(rows)
      samplesMs.push(Number((yield* Clock.currentTimeNanos) - start) / 1e6)
      if (sample.unknown !== 0 || sample.knownPssBytes !== totals.knownPssBytes) return yield* Effect.die('Unexpected synthetic PSS total')
    }
    const medianMs = samplesMs.toSorted((a, b) => a - b)[Math.floor(samplesMs.length / 2)]
    yield* Console.log(JSON.stringify({ scope: 'synthetic smaps_rollup decode and parse', ...totals, medianMs, samplesMs }))
  }
})

if (import.meta.main) NodeRuntime.runMain(benchmark)
