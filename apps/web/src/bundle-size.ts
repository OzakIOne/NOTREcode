import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Console, Effect } from 'effect'
import { type BuiltChunk, type BuiltFile, buildWeb } from './build.ts'

/**
 * Gzip budgets for what a phone downloads before the page runs (README, "Bundle budgets"); a view that needs more is a
 * lazy child, not a raised number. To raise one: measure with `node apps/web/src/bundle-size.ts`, try lazy loading and
 * trimming first, then raise with the measured before/after numbers and the reason in the change description.
 */
// Entry 89 000 → 89 300, initial 414 500 → 415 300 on 2026-12-18 (bundle-budget test on a Linux fleet host): main measured entry
// 88 874, initial 414 885 B gz (already over its initial budget there); one icon per view on a rail, the Thread titles,
// the rail's own scroller, reload-on-update, the prose path refs and the status item card take it to 89 242 and 415 251.
// All run at boot.
// Entry 89 500 → 90 700, initial 416 200 → 418 400 on 2026-12-18 (bundle-budget test on this host): main (4ae00826b)
// measures entry 89 765, initial 416 952 B gz (already over its own budget there). The project bubbles' shell side takes
// it to 90 618 and 418 301 (+853 / +1 349): the layout's project scope and bubble list (`SetProjectScope`, `SetProjects`),
// the rail's head and second column (`railHead`, `railBeside`, `offRail`), a right click's menu at the pointer, the
// phone's lead region, the page attributes the shell writes for the bubbles and a kind opening on the chosen project
// (VP21). Each lives in the shell's eager update, view or subscriptions, not in a lazy child; the bubbles' own `ring`
// tones already moved out of the shared tint table into the lazy bubblify island (−45 B).
// Entry 90 800 → 92 400, initial 418 900 → 422 000 on 2026-12-19 (bundle-budget test on this Linux host, after the rebase
// onto origin/main 358ac890a): main alone measures entry 91 282, initial 420 237 B gz (already over its own 89 500 budget);
// with the bubbles' shell side the rebased branch measures entry 92 340, initial 421 785 (+1 058 / +1 548 over main).
// Initial 422 000 → 426 500 on 2026-12-24 (bundle-budget test on this Linux host, run 5e5068489fff4e08): the tab memory line
// measures initial 426 288 B gz. A long thread's window of messages, the space that stands for the ones let go and the
// place being read are in the thread view, which draws with the page. Not all of it is needed for the first paint: what
// a late page, a far jump and a reload add is to load after it, and this number goes down again with that change
// (plans/work/web-thread-ux.md, ^pg6sz2kb).
// Initial 426 900 → 421 900 on 2026-12-26 (bundle-budget test on a Linux host, run 61f4e05b7a8a7057): main 35c8260a706d
// measures 416 852 B gz with the first-load lines of 25 December. The limit is that size plus 5 KB, so that the room won
// is not lost again (plans/work/web-thread-ux.md, ^fstcap5k).
// Initial 421 900 → 424 500 on 2026-12-27 (`node apps/web/src/bundle-size.ts` on a Linux host): main ff70b00a5371 measures
// 415 792 B gz, zen mode 424 982, and 423 996 once the bar's scroll watcher (`phone-bar-scroll.ts`) and what the new page
// and a phone's header read (`page-heads.ts`) load after the page. What stays draws or answers on the first screen: the
// bar's own places, the thread header's Back and project mark, the pinned searches and how a page of older messages lands
// under a moving scroll (`scroll-motion.ts`).
// Initial 424 500 → 425 000 on 2026-12-27 (same command and host): main b6f19c598c47 plus zen mode measures 424 737 B gz with
// the room kept above the loaded messages and the running subagents' button. The room is on the page before the first
// scroll (`HistoryReserve`): loaded later, the first flick up a long thread would stop at a wall again.
// Initial 425 000 → 425 500 on 2027-01-02 (`node apps/web/src/bundle-size.ts`, bundle-budget test on the fleet): main
// fedfb518a123 measures 424 830 B gz; with "where a thread runs" (Runs on provider clouds, the Claude Code sheet) the
// first load measures 425 210 B (+380, landing lead's measurement). Moving the cloud branch behind a lazy part saved
// nothing: the thread view keeps the cloud sheet's state, which must survive closing the sheet. Another finished line
// needs about 200 B on top, so the room is 425 500 (plans/work/cloud-sessions.md).
export const webBudgets = { entryGzipBytes: 92_400, initialGzipBytes: 425_500 } as const

/** The gzip size a server sends, with the platform's `CompressionStream` (browsers and Node alike). */
const gzipBytes = (text: string) =>
  Effect.promise(() => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).pipe(
    Effect.map(buffer => buffer.byteLength),
  )

export interface ChunkSize {
  readonly fileName: string
  readonly bytes: number
  readonly gzipBytes: number
  readonly isEntry: boolean
  readonly isDynamicEntry: boolean
  /** Loaded with the page: the entry or a chunk it imports statically. */
  readonly initial: boolean
  readonly modules: BuiltChunk['modules']
}

/** The entry chunks and everything they import statically: what the browser fetches before the first render. */
const initialChunks = (chunks: ReadonlyArray<BuiltChunk>): ReadonlySet<string> => {
  const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
  const seen = new Set<string>()
  const visit = (name: string): void => {
    if (seen.has(name)) return
    seen.add(name)
    for (const imported of byName.get(name)?.imports ?? []) visit(imported)
  }
  for (const chunk of chunks) if (chunk.isEntry) visit(chunk.fileName)
  return seen
}

/** Sizes every chunk of an in-memory web build, raw and gzipped. */
export const measureBuild = Effect.fn('web bundle measure')(function* (files: ReadonlyArray<BuiltFile>) {
  const built = files.filter((file): file is BuiltChunk => file.kind === 'chunk')
  const initial = initialChunks(built)
  const chunks = yield* Effect.forEach(built, chunk =>
    gzipBytes(chunk.text).pipe(
      Effect.map((gzip): ChunkSize => ({
        fileName: chunk.fileName,
        bytes: chunk.text.length,
        gzipBytes: gzip,
        isEntry: chunk.isEntry,
        isDynamicEntry: chunk.isDynamicEntry,
        initial: initial.has(chunk.fileName),
        modules: chunk.modules,
      })),
    ),
  )

  const sum = (selected: ReadonlyArray<ChunkSize>) => selected.reduce((total, chunk) => total + chunk.gzipBytes, 0)
  return {
    chunks,
    entryGzipBytes: sum(chunks.filter(chunk => chunk.isEntry)),
    initialGzipBytes: sum(chunks.filter(chunk => chunk.initial)),
    totalGzipBytes: sum(chunks),
  }
})

const packageOf = (id: string) =>
  /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/u.exec(id)?.[1] ?? /(?:apps|packages|plugins)\/[^/]+/u.exec(id)?.[0] ?? id

const report = (measured: Effect.Success<ReturnType<typeof measureBuild>>) => {
  const kind = (chunk: ChunkSize) => {
    if (chunk.isEntry) return 'entry'
    if (chunk.initial) return 'initial'
    if (chunk.isDynamicEntry) return 'lazy'
    return 'shared'
  }
  const rows = measured.chunks
    .toSorted((left, right) => right.gzipBytes - left.gzipBytes)
    .map(chunk => `${kind(chunk).padEnd(8)}${String(chunk.bytes).padStart(9)} B ${String(chunk.gzipBytes).padStart(8)} B gz  ${chunk.fileName}`)
  const byPackage = new Map<string, number>()
  const modules = measured.chunks.flatMap(chunk => chunk.modules.map(module => ({ ...module, initial: chunk.initial })))
  for (const module of modules.filter(entry => entry.initial))
    byPackage.set(packageOf(module.id), (byPackage.get(packageOf(module.id)) ?? 0) + module.renderedBytes)
  const largest = modules.toSorted((left, right) => right.renderedBytes - left.renderedBytes).slice(0, 25)
  return [
    ...rows,
    `entry ${measured.entryGzipBytes} B gz (budget ${webBudgets.entryGzipBytes}) · initial ${measured.initialGzipBytes} B gz (budget ${webBudgets.initialGzipBytes}) · all ${measured.totalGzipBytes} B gz · zlib ${globalThis.process.versions.zlib}`,
    '',
    'Initial chunks by package (rendered bytes, before minification):',
    ...[...byPackage]
      .toSorted((left, right) => right[1] - left[1])
      .slice(0, 20)
      .map(([name, bytes]) => `${String(bytes).padStart(9)}  ${name}`),
    '',
    'Largest modules (rendered bytes, before minification):',
    ...largest.map(
      module =>
        `${String(module.renderedBytes).padStart(9)}  ${module.initial ? 'initial' : 'lazy   '}  ${module.id.replace(/^.*node_modules\//u, '').replace(/^.*?\/(apps|packages|plugins)\//u, '$1/')}`,
    ),
  ].join('\n')
}

if (import.meta.main)
  buildWeb({ write: false }).pipe(
    Effect.flatMap(measureBuild),
    Effect.flatMap(measured => Console.log(report(measured))),
    NodeRuntime.runMain,
  )
