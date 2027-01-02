import { report } from './report.ts'

/**
 * The fixture on Bun: `bun run` this file, and it prints the report as one JSON line, the way the other runtime fixtures
 * in this repository report that they are up. Bun's globals are typed by hand — `bun-types` is not installed, and a
 * `declare` emits nothing — so the file imports nothing for the runtime it runs on.
 */
declare const Bun: { readonly version: string }

console.log(JSON.stringify({ version: Bun.version, report: report() }))
