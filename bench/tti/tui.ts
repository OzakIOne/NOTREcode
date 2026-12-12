import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@maocode/host'
import { Console, Effect, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

// Python supplies the PTY; the synchronized-update terminator is emitted after every complete paint. A row names both
// the shared-server mode the sample ran in and whether a previous session's cache was there to paint, because those are
// what move the first frame; each sample then stops the daemons it started, by the pid its own slot names.
const runner = String.raw`
import json, os, pty, select, signal, struct, sys, tempfile, termios, fcntl, time, statistics

entry = os.path.abspath(sys.argv[1])
node = sys.argv[2]
runs = int(sys.argv[3])
if runs < 1:
    raise SystemExit('runs must be positive')

def shebang_flags(path):
    """The node flags the entry's shebang carries: '#!/usr/bin/env -S node --max-semi-space-size=2' -> its flags."""
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as handle:
            first = handle.readline()
    except OSError:
        return []
    if not first.startswith('#!'):
        return []
    words = first[2:].split()
    start = next((index for index, word in enumerate(words) if os.path.basename(word) == 'node'), -1)
    if start < 0:
        return []
    return [word for word in words[start + 1:] if word.startswith('-')]

flags = shebang_flags(entry)

# The three threads a cached row leaves behind, in the document apps/tui/src/app/first-frame.ts decodes: a version, the
# millis the session last saw them, and the threads as the sidebar lists them.
CACHED_TITLE = 'the fleet report'

def thread(title, index):
    return {'id': 'tti-' + str(index), 'title': title, 'project': None, 'createdBy': {'id': 'tti-runner', 'kind': 'human', 'installation': None}, 'createdAt': index, 'updatedAt': index, 'archivedAt': None, 'forkedFrom': None, 'importedFrom': None}

CACHED = {'version': 1, 'at': 0, 'threads': [thread('why the TUI draws twice', 1), thread('q38 first frame', 2), thread(CACHED_TITLE, 3)]}

def server_pids(root):
    """Every pid this sample's own slot files name: servers/<key>/server.json, the daemon a sample spawned."""
    directory = os.path.join(root, 'servers')
    pids = []
    try:
        names = sorted(os.listdir(directory))
    except OSError:
        return pids
    for name in names:
        try:
            with open(os.path.join(directory, name, 'server.json'), 'r', encoding='utf-8') as handle:
                slot = json.load(handle)
        except (OSError, ValueError):
            continue
        pid = slot.get('pid')
        if isinstance(pid, int):
            pids.append(pid)
    return pids

def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True

def gone(pids, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if not any(alive(pid) for pid in pids):
            return
        time.sleep(0.01)

def stop(pids):
    """SIGTERM every pid, then wait for the processes to leave: a daemon outliving killpg is the leak this closes. A
    daemon holding a loaded project does not exit on a drain, so the same 5 s grace mao server stop uses, then SIGKILL."""
    for pid in pids:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    gone(pids, 5)
    for pid in pids:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    gone(pids, 2)

failures = []
for mode, cached in [(mode, cached) for mode in ('off', 'auto') for cached in (False, True)]:
    load_before = os.getloadavg()[0]
    samples = []
    for index in range(runs):
        with tempfile.TemporaryDirectory(prefix='mao-tti-') as root:
            if cached:
                os.makedirs(os.path.join(root, 'tui'), exist_ok=True)
                with open(os.path.join(root, 'tui', 'first-frame.json'), 'w', encoding='utf-8') as handle:
                    json.dump(CACHED, handle)
            master, slave = pty.openpty()
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
            settings = termios.tcgetattr(slave)
            settings[3] &= ~termios.ECHO
            termios.tcsetattr(slave, termios.TCSANOW, settings)
            start = time.monotonic()
            pid = os.fork()
            if pid == 0:
                os.setsid()
                fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
                for fd in (0, 1, 2): os.dup2(slave, fd)
                os.close(master)
                os.close(slave)
                os.chdir(root)
                path = os.environ.get('PATH', '/usr/bin:/bin')
                os.environ.clear()
                os.environ.update(PATH=path, HOME=root, NOTRECODE_HOME=root, NOTRECODE_PROJECT=root, NOTRECODE_SHARED_SERVER=mode, TERM='xterm-256color')
                os.execv(node, [node, *flags, entry, 'tui', '--color', 'none'])
            os.close(slave)
            output = b''
            first = None
            accepted = None
            try:
                os.write(master, b'ttiquartz')
                deadline = start + 60
                try:
                    while accepted is None or first is None:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0: raise RuntimeError('TUI readiness timed out: ' + repr(output[-2000:]))
                        ready, _, _ = select.select([master], [], [], remaining)
                        if not ready: continue
                        data = os.read(master, 65536)
                        if not data: raise RuntimeError('TUI exited before readiness: ' + repr(output[-2000:]))
                        output += data
                        now = (time.monotonic() - start) * 1000
                        if first is None and b'\x1b[?2026l' in output:
                            first = now
                        marker = output.find(b'ttiquartz')
                        if marker >= 0 and b'\x1b[?2026l' in output[marker:]:
                            accepted = now
                except OSError:
                    raise RuntimeError('TUI exited before readiness: ' + repr(output[-2000:]))
            finally:
                try: os.killpg(pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError): pass
                os.waitpid(pid, 0)
                os.close(master)
                pids = server_pids(root)
                stop(pids)
                leftovers = [server for server in pids if alive(server)]
            samples.append({'firstFrameMs': round(first, 1), 'inputAcceptedMs': round(accepted, 1), 'servers': len(pids), 'leftovers': len(leftovers)})
            if leftovers:
                failures.append('mao tui ' + mode + ' sample ' + str(index) + ' left ' + str(len(leftovers)) + ' server process(es) running after the sample (pids ' + ', '.join(str(server) for server in leftovers) + ')')
            if cached and CACHED_TITLE.encode() not in output:
                failures.append('mao tui ' + mode + ' cached sample ' + str(index) + ' painted none of the three cached threads: ' + entry + ' does not paint <home>/tui/first-frame.json before it boots (apps/tui/src/app/first-frame.ts, apps/tui/src/main.ts)')
    load_after = os.getloadavg()[0]
    print(json.dumps({'surface': 'mao tui', 'entry': entry, 'mode': mode, 'cached': cached, 'samples': samples, 'median': {'firstFrameMs': round(statistics.median(sample['firstFrameMs'] for sample in samples), 1), 'inputAcceptedMs': round(statistics.median(sample['inputAcceptedMs'] for sample in samples), 1)}, 'load': [round(load_before, 2), round(load_after, 2)]}), flush=True)

for failure in failures:
    print('row failed: ' + failure, file=sys.stderr, flush=True)
if failures:
    raise SystemExit(1)
`

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  if (args.length > 2 || (args[1] !== undefined && !/^[1-9]\d*$/u.test(args[1]))) {
    return yield* Effect.fail(new Error('Usage: node bench/tti/tui.ts [entry] [runs=5]'))
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const entry = args[0] ?? new URL('../../apps/cli/src/main.ts', import.meta.url).pathname
  const host = yield* Host
  const child = yield* spawner.spawn(ChildProcess.make('python3', ['-c', runner, entry, host.execPath, args[1] ?? '5']))
  yield* Effect.forkScoped(Stream.runForEach(child.stderr.pipe(Stream.decodeText()), text => Console.error(text)))
  const output = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString)
  const code = yield* child.exitCode
  yield* Console.log(output.trimEnd())
  if (code !== 0) return yield* Effect.fail(new Error(`PTY benchmark exited ${code}`))
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
