import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

// The entry runs the way its shebang does (`#!/usr/bin/env -S node --max-semi-space-size=2`), so an RSS-bearing sample
// measures the bundle a person installs rather than a bare `node` with the default young generation.
const runner = String.raw`
import json, os, pty, re, select, signal, subprocess, sys, tempfile, time

entry = os.path.abspath(sys.argv[1])
runs = int(sys.argv[2])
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
version = re.compile(r'^mao \S+')

# A chat row exited 2 printing its own help (it needs a thread), so every one-shot row is a command a person runs to
# completion, and only the two interactive rows stay on a PTY, stopping at the prompt they draw.
rows = [('mao --version', ['--version'], False), ('mao --help', ['--help'], False), ('mao status', ['status'], False), ('mao threads list', ['threads', 'list'], False), ('mao', [], True), ('mao repl', ['repl'], True)]
failures = []
with tempfile.TemporaryDirectory(prefix='maocode-tti-') as scratch:
    for surface, args, terminal in rows:
        load_before = os.getloadavg()[0]
        samples = []
        for index in range(runs):
            home = os.path.join(scratch, surface.replace(' ', '-') + str(index))
            os.mkdir(home)
            env = dict(PATH=os.environ.get('PATH', '/usr/bin:/bin'), HOME=home, NOTRECODE_HOME=home, NOTRECODE_PROJECT=home, NOTRECODE_SHARED_SERVER='off', TERM='xterm-256color')
            master = slave = None
            child = None
            first = b''
            started = time.monotonic()
            try:
                if terminal:
                    master, slave = pty.openpty()
                    child = subprocess.Popen(['node', *flags, entry, *args], cwd=home, env=env, stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
                    os.close(slave)
                    slave = None
                    fd = master
                    marker = '› '.encode()
                else:
                    child = subprocess.Popen(['node', *flags, entry, *args], cwd=home, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
                    fd = child.stdout.fileno()
                    marker = None
                data = b''
                deadline = started + 60
                while True:
                    ready, _, _ = select.select([fd], [], [], max(0, deadline - time.monotonic()))
                    if not ready:
                        raise RuntimeError(surface + ' timed out before actionable output')
                    chunk = os.read(fd, 65536)
                    if not chunk:
                        raise RuntimeError(surface + ' exited before stdout; no TTI sample')
                    data += chunk
                    if marker is None:
                        first = data.strip()
                        if first:
                            samples.append((time.monotonic() - started) * 1000)
                            break
                    elif marker in data:
                        samples.append((time.monotonic() - started) * 1000)
                        break
                if not terminal:
                    code = child.wait(timeout=60)
                    if code != 0:
                        failures.append(surface + ' sample ' + str(index) + ' exited ' + str(code) + ': ' + repr(first[:200]))
                    elif surface == 'mao --version' and not version.match(first.split(b'\n')[0].decode(errors='replace')):
                        failures.append(surface + ' sample ' + str(index) + ' printed ' + repr(first[:200]) + ', not a mao version line')
            finally:
                if child is not None:
                    if child.poll() is None:
                        try:
                            os.killpg(child.pid, signal.SIGKILL)
                        except (ProcessLookupError, PermissionError):
                            pass
                    child.wait()
                if slave is not None:
                    os.close(slave)
                if master is not None:
                    os.close(master)
        load_after = os.getloadavg()[0]
        print(json.dumps({'surface': surface, 'entry': entry, 'samples': [round(value, 1) for value in samples], 'median': round(sorted(samples)[len(samples) // 2], 1) if samples else None, 'load': [round(load_before, 2), round(load_after, 2)]}), flush=True)

for failure in failures:
    print('row failed: ' + failure, file=sys.stderr, flush=True)
if failures:
    raise SystemExit(1)
`

const main = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  if (args.length > 2 || (args[1] !== undefined && !/^[1-9]\d*$/u.test(args[1]))) {
    return yield* Effect.fail(new Error('Usage: node bench/tti/cli.ts [entry] [runs=5]'))
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* spawner.spawn(
    ChildProcess.make('python3', ['-c', runner, args[0] ?? new URL('../../apps/cli/src/main.ts', import.meta.url).pathname, args[1] ?? '5'], {
      stdout: 'inherit',
      stderr: 'inherit',
    }),
  )
  const code = yield* child.exitCode
  if (code !== 0) return yield* Effect.fail(new Error(`CLI benchmark exited ${code}`))
})

NodeRuntime.runMain(main.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
