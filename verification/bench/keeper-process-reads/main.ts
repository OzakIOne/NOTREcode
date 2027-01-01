import { ToolProcesses } from '../../../plugins/agent-runtimes/src/keeper/tool-groups.ts'

// f7kpr3wf. One synthetic burst of follow() reads, with one active tool per CLI.
// Excludes spawning ps, formatting lstart, pipe traffic and scheduling across keepers.
// The count is an input scenario, never an inferred number of reads per second.
const cliPids = Array.from({ length: 34 }, (_, index) => 100 + index * 3)
const row = (pid: number, parent: number, group: number) => `  ${pid}  ${parent}  ${group} Tue Dec 22 10:00:00 2026\n`

for (const size of [500, 2_000, 5_000]) {
  const listing = [
    ...cliPids.flatMap(cli => [row(cli, 1, cli), row(cli + 1, cli, cli + 1), row(cli + 2, cli + 1, cli + 1)]),
    ...Array.from({ length: size - cliPids.length * 3 }, (_, index) => row(1000 + index, 1, 1000 + index)),
  ].join('')

  for (const active of [1, 8, cliPids.length]) {
    const readers = cliPids.slice(0, active)
    const samples = []
    for (let round = 0; round < 11; round++) {
      const start = performance.now()
      for (const cli of readers) {
        const rows = ToolProcesses.parse(listing)
        const tools = rows.some(process => process.pid === cli) ? ToolProcesses.of(rows, cli) : []
        if (rows.length !== size || tools.length !== 2 || tools.some(tool => tool.pgid !== cli + 1))
          throw new Error(`Unexpected synthetic process group for CLI ${cli}`)
      }
      if (round > 0) samples.push(performance.now() - start)
    }
    console.log(JSON.stringify({ rowsPerRead: size, reads: active, serialBurstMs: samples }))
  }
}
