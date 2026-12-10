// A fake `claude -p --input-format stream-json` that replays one recorded capture of the real CLI (`*.ndjson` beside
// it, recorded by poc/claude-live-capture). It answers only what the capture proves: it waits for each stdin line the
// capture holds, checks its type, priority and request subtype, maps the capture's ids onto the live ones, and prints
// the CLI's lines in their recorded order. A stdin line the capture does not expect is a failure (exit 70), never a guess.
//
// FAKE_CLAUDE_CAPTURE=<file.ndjson>  the capture to replay
// FAKE_CLI_SPAWNS=<file>             one line appended per start; the line count picks the capture's spawn segment
//                                    (a capture with `--resume` holds one segment per process)
/* oxlint-disable no-restricted-imports -- a child script tests spawn, with no Effect runtime: it reads its capture file */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const capture = process.env.FAKE_CLAUDE_CAPTURE
if (capture === undefined) {
  process.stderr.write('fake-claude: set FAKE_CLAUDE_CAPTURE to a claude-live capture\n')
  process.exit(64)
}
const spawns = process.env.FAKE_CLI_SPAWNS
const started = spawns !== undefined && existsSync(spawns) ? readFileSync(spawns, 'utf8').split('\n').filter(Boolean).length : 0
if (spawns !== undefined) appendFileSync(spawns, `${process.pid} ${process.argv.slice(2).join(' ')}\n`)

const records = readFileSync(capture, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map(line => JSON.parse(line))
const segments = []
for (const record of records) {
  if (record.dir === 'spawn') segments.push([])
  else if (segments.length > 0 && ['stdin', 'stdout', 'exit'].includes(record.dir)) segments.at(-1).push(record)
}
const segment = segments[started]
if (segment === undefined) {
  process.stderr.write(`fake-claude: the capture holds ${segments.length} start(s), this is start ${started + 1}\n`)
  process.exit(65)
}

/** Captured id -> live id, for message uuids and control request ids the caller chose. */
const ids = new Map()
const live = text => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|req_[0-9a-f]+/g, id => ids.get(id) ?? id)

const pending = []
const waiting = []
let ended = false
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let at
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, at).trim()
    buffer = buffer.slice(at + 1)
    if (line === '') continue
    const parsed = JSON.parse(line)
    const waiter = waiting.shift()
    if (waiter) waiter(parsed)
    else pending.push(parsed)
  }
})
process.stdin.on('end', () => {
  ended = true
  for (const waiter of waiting.splice(0)) waiter(null)
})
const nextInput = () => (pending.length > 0 ? Promise.resolve(pending.shift()) : ended ? Promise.resolve(null) : new Promise(resolve => waiting.push(resolve)))

const refuse = message => {
  process.stderr.write(`fake-claude: ${message}\n`)
  process.exit(70)
}

const expect = async recorded => {
  const got = await nextInput()
  // A recorded process that kept running after its stdin closed (a background task) replays on without more input.
  if (got === null) return
  if (got.type !== recorded.type) refuse(`expected a ${recorded.type} line, got ${got.type}`)
  if (recorded.type === 'user') {
    if ((got.priority ?? null) !== (recorded.priority ?? null)) refuse(`expected priority ${recorded.priority ?? 'none'}, got ${got.priority ?? 'none'}`)
    if (typeof got.uuid === 'string') ids.set(recorded.uuid, got.uuid)
  }
  if (recorded.type === 'control_request') {
    if (got.request?.subtype !== recorded.request?.subtype) refuse(`expected control_request ${recorded.request?.subtype}, got ${got.request?.subtype}`)
    ids.set(recorded.request_id, got.request_id)
  }
}

for (const record of segment) {
  if (record.dir === 'stdin') await expect(record.data)
  else if (record.dir === 'stdout') process.stdout.write(`${live(JSON.stringify(record.data))}\n`)
  else if (record.dir === 'exit') process.exit(record.data.code ?? 1)
}
// The capture ended with the harness stopping the CLI: wait for stdin to close, as the real one would.
while ((await nextInput()) !== null);
process.exit(0)
