import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsList, runsRecord } from '@notrecode/runs/contracts'
import { Effect, FileSystem, Option, Path, Random } from 'effect'
import { Digest } from 'effect/crypto'
import { ClaudeSessions } from './claude-session.ts'
import { activeStates } from './active-states.ts'
import { ExternalReceipt, warmStep } from './external-receipt.ts'
import { decodeSpoolEntry, type SpoolEntry } from './keeper/wire.ts'
import { SessionLines } from './session-lines.ts'

/** Recovery tolerates damaged rows. Deletion requires positive evidence for the entire stream. */
type Proof = Extract<SpoolEntry, { _tag: 'Exit' }>['settled']

/**
 * What the lines of a session leave open: a message whose last word is not a result that answered it, because it was
 * queued, given back or cut by a Stop, may be sent again, and that decision reads its names here; a background task with
 * no end still has its output looked up here. One that cannot be told counts as open.
 */
const openWork = () => {
  const messages = new Set<string>()
  const tasks = new Set<string>()

  return {
    see: (text: string) => {
      const line = Option.getOrUndefined(SessionLines.decode(text))
      if (line === undefined) return
      const given = SessionLines.givenBack(line)
      if (given !== undefined) messages.add(SessionLines.ownId(given))
      const answered = line.type === 'result' && !SessionLines.aborted(line)
      for (const uuid of SessionLines.named(line)) {
        if (answered) messages.delete(uuid)
        else messages.add(uuid)
      }
      for (const { taskId } of SessionLines.outputsNamed(line)) tasks.add(taskId)
      if (line.type !== 'system' || line.task_id === undefined) return
      if (line.subtype === 'task_started') tasks.add(line.task_id)
      if (line.subtype === 'task_notification') tasks.delete(line.task_id)
    },
    none: () => messages.size === 0 && tasks.size === 0,
  }
}

export const endedSession = (turn = false) => {
  let closed = false
  let opened = false
  let last = 0
  let ack = 0
  let proof: Proof
  const work = openWork()
  const accept = (row: string) => {
    const decoded = decodeSpoolEntry(row)
    if (Option.isNone(decoded) || closed) return false
    const entry = decoded.value
    if (!opened) {
      if (entry._tag !== 'Opened' || !entry.token) return false
      opened = true
    } else if (entry._tag === 'Line') {
      last += 1
      if (entry.seq !== last) return false
      work.see(entry.text)
    } else if (entry._tag === 'Reader') {
      if (!entry.id || entry.after < 0 || entry.after > last) return false
    } else if (entry._tag === 'Unrecorded') {
      // Forbids to cut an open session; this one is judged by its end and its runs.
    } else if (entry._tag === 'Identity') {
      if (!entry.sessionId || entry.seq !== last) return false
    } else if (entry._tag === 'Ack') {
      if (entry.seq < ack || entry.seq > last) return false
      ack = entry.seq
    } else {
      if (entry._tag !== 'Exit' || last === 0 || ack !== last || entry.exitCode !== 0 || entry.signal !== null || (!turn && !entry.settled) || !work.none()) return false
      closed = true
      proof = entry.settled
    }
    return true
  }
  return { accept, closed: () => closed, proof: () => proof }
}

export const sweepAllowance = (spent: number, size: number) => (spent === 0 || spent + size * 2 <= 4 * 1024 * 1024 ? size * 2 : 0)

/** Chain SHA-256 over fixed-size pieces. A short read can only cause a conservative mismatch. */
const scan = (file: string, validate: boolean, turn = false) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const hash = yield* Digest.Digest
    const handle = yield* fs.open(file)
    const state = endedSession(turn)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let carry = ''
    let peak = 0
    let digest: Uint8Array = new Uint8Array(32)
    let size = 0
    while (true) {
      const part = yield* handle.readAlloc(64 * 1024)
      if (Option.isNone(part)) break
      const bytes = part.value
      size += bytes.length
      const block = new Uint8Array(32 + bytes.length)
      block.set(digest)
      block.set(bytes, 32)
      digest = yield* hash.digest(Digest.sha256, block)
      if (!validate) continue
      const chunk = decoder.decode(bytes, { stream: true })
      let from = 0
      for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', from)) {
        const row = carry + chunk.slice(from, end)
        peak = Math.max(peak, row.length)
        if (!state.accept(row)) return
        carry = ''
        from = end + 1
      }
      carry += chunk.slice(from)
      if (carry.length > 16 * 1024 * 1024) return
    }
    if (carry || decoder.decode()) return

    return { closed: state.closed(), proof: state.proof(), size, peak, digest: Array.from(digest).join('.') }
  }).pipe(Effect.scoped, Effect.provide(Digest.layerWebCrypto))

// A single-turn keeper has no shared-session settlement receipt. Its completed run owns the whole stream.
export const inspectTurn = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const stat = yield* fs.stat(file)
  if (stat.type !== 'File' || Option.isNone(stat.mtime)) return
  const read = yield* scan(file, true, true)
  if (!read?.closed || read.size !== Number(stat.size)) return

  return { ...read, time: stat.mtime.value.getTime() }
})

export const inspectEnded = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const stat = yield* fs.stat(file)
  if (Option.isNone(stat.mtime)) return
  const read = yield* scan(file, true)
  if (!read?.proof || read.size !== Number(stat.size)) return

  return { ...read, proof: read.proof, time: stat.mtime.value.getTime() }
})

export const removeUnchanged = Effect.fnUntraced(function* (file: string, seen: { size: number; time: number; digest: string }) {
  const fs = yield* FileSystem.FileSystem
  const read = yield* scan(file, false)
  if (read?.digest !== seen.digest || read.size !== seen.size) return false
  const stat = yield* fs.stat(file)
  if (Number(stat.size) !== seen.size || !Option.exists(stat.mtime, time => time.getTime() === seen.time)) return false
  yield* fs.remove(file)

  return true
})

/** More runs of one thread than this are not read through: the record of such a thread stays. */
const runsRead = 200

/**
 * Whether every run of the thread that used this session is over for good. A failed or stopped one is over too, but Retry
 * settles it from the session's lines, so only `completed` counts; a thread whose runs do not all fit is not told.
 */
export const overForGood = Effect.fnUntraced(function* (input: { readonly threadId: string; readonly kind: string; readonly keeperId: string }) {
  const kernel = yield* Kernel
  const runs = yield* kernel.invoke(runsList, { threadId: input.threadId, limit: runsRead })
  if (runs.length >= runsRead || runs.some(run => activeStates.some(state => state === run.state))) return false
  const own = runs.filter(run => run.kind === input.kind)
  const usesSession = (runId: string) =>
    Effect.map(kernel.invoke(runsRecord, { runId }), record =>
      record.entries.some(entry => entry.name === warmStep && Option.exists(ExternalReceipt.readWarm(entry.data), turn => turn.keeperId === input.keeperId)),
    )
  const newest = own[0]
  if (newest?.state !== 'completed' || !(yield* usesSession(newest.runId))) return false
  const retried = yield* Effect.findFirst(
    own.filter(run => run.state !== 'completed'),
    run => usesSession(run.runId),
  )

  return Option.isNone(retried)
})

/** Sample a different window each boot so old, unprovable files cannot starve later ones. */
export const sweepEnded = Effect.fnUntraced(function* (
  directory: string,
  names: readonly string[],
  kind: string,
  gone: (pid: number) => Effect.Effect<boolean>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const files = names.filter(name => /^session-[a-f0-9]{16}\.spool\.jsonl$/u.test(name))
  const start = yield* Random.nextIntBetween(0, Math.max(1, files.length))
  let count = 0
  let bytes = 0
  let spent = 0
  for (const name of [...files.slice(start), ...files.slice(0, start)].slice(0, 12)) {
    yield* Effect.gen(function* () {
      const file = path.join(directory, name)
      const id = name.slice(0, -'.spool.jsonl'.length)
      if (yield* fs.exists(path.join(directory, id + '.json'))) return
      const stat = yield* fs.stat(file)
      const size = Number(stat.size)
      const allowance = sweepAllowance(spent, size)
      if (allowance === 0 || stat.type !== 'File') return
      spent += allowance
      const original = yield* inspectEnded(file)
      if (!original) return
      const proof = original.proof
      if (proof === undefined || proof.keeperId !== id || !proof.threadId || proof.pid <= 0 || !(yield* gone(proof.pid))) return
      const threadId = proof.threadId
      const lock = yield* ClaudeSessions.startLock(threadId)
      yield* lock.take
      if (!(yield* overForGood({ threadId, kind, keeperId: id }))) return
      if ((yield* fs.readDirectory(directory)).some(other => other.startsWith(id + '.') && other !== name && other !== id + '.end.jsonl')) return
      if (!(yield* removeUnchanged(file, original))) return
      count += 1
      bytes += size
    }).pipe(Effect.scoped, Effect.ignoreCause)
  }
  yield* Effect.logInfo('ended session spools removed', { count, bytes })
})
