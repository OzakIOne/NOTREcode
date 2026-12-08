// imbalance.mjs <gates.jsonl> <results.json>: replays the static shard plan of every recorded full unit run (the plan
// shard-unit.sh's LPT makes from the durations, with the workers each run really got) and prints, per run, the wall
// time, the end spread, and each host's measured reference-seconds per wall second against the capacity its `speed`
// promises. The gap is why the static split ended 30 to 250 s apart: the lander's 4 workers deliver about 3.1
// reference-second per worker, not the configured 4.8, but the plan still sends it 80 % of the work.
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Stdio } from 'effect'

const SPEED = { m1: 4.8, emi: 1.2, cachyos: 1.0 }

const replay = (resultsText, gatesText) => {
  const r = JSON.parse(resultsText)
  const files = Object.entries(r.projects.unit.files).map(([f, e]) => ({ f, ms: e.duration }))
  const records = gatesText
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
    .filter(x => x.shards && x.mode === 'full' && x.shards.length >= 2)
  const runs = records.map(record => {
    const hosts = record.shards.map(s => ({
      name: s.host,
      w: s.workers,
      s: SPEED[s.host] ?? 1,
      lanes: Array(Math.max(1, s.workers)).fill(0),
      ms: 0,
    }))
    for (const { ms } of [...files].sort((a, b) => b.ms - a.ms)) {
      let best
      let bestEnd = Infinity
      let lane = 0
      for (const h of hosts) {
        const i = h.lanes.indexOf(Math.min(...h.lanes))
        const end = h.lanes[i] + ms / h.s
        if (end < bestEnd) {
          best = h
          bestEnd = end
          lane = i
        }
      }
      best.lanes[lane] = bestEnd
      best.ms += ms
    }
    return {
      at: record.at,
      gateSeconds: record.tasks.tests,
      wallSeconds: Math.max(...record.shards.map(s => s.runSeconds)),
      spreadSeconds: Math.max(...record.shards.map(s => s.runSeconds)) - Math.min(...record.shards.map(s => s.runSeconds)),
      hosts: hosts.map((h, i) => ({
        host: h.name,
        workers: h.w,
        plannedReferenceSeconds: Math.round(h.ms / 1000),
        runSeconds: record.shards[i].runSeconds,
        measuredReferencePerSecond: +(h.ms / 1000 / record.shards[i].runSeconds).toFixed(1),
        promisedReferencePerSecond: +(h.w * (SPEED[h.name] ?? 1)).toFixed(1),
      })),
    }
  })
  const spreads = runs.map(x => x.spreadSeconds).sort((a, b) => a - b)
  const median = spreads[Math.floor(spreads.length / 2)]
  return { source: { gatesPath, resultsPath, speedConstants: SPEED }, runs, spreadSeconds: { median, max: spreads.at(-1) } }
}

Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const usage = 'Usage: node bench/unit-speed/queue/imbalance.mjs <gates.jsonl> <results.json>'
  const [gatesPath, resultsPath] = yield* (yield* Stdio.Stdio).args
  if (gatesPath === undefined || resultsPath === undefined) {
    yield* Console.log(usage)
    return 2
  }
  const report = replay(yield* fs.readFileString(resultsPath), yield* fs.readFileString(gatesPath))
  yield* Console.log(JSON.stringify(report, null, 2))
}).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
