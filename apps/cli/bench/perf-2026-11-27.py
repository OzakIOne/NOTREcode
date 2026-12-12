"""Measure split macOS CLI bundles without touching the real installation.

Build each side under SCRATCH/SIDE/dist, then run this as SCRATCH warm SIDE [SIDE].
Other modes: cold (empty installation per process), cached (prime V8 then warm),
coverage (loaded file modules), profile (CPU profiles: doctor, prompt, accounts).
"""

import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import statistics
import struct
import subprocess
import sys
import tempfile
import termios
import time

COMMANDS = {
    'version': ['--version'], 'help': ['--help'], 'status': ['status'],
    'threads': ['threads', 'list'], 'accounts': ['accounts', 'list'], 'doctor': ['doctor'],
    'budgets': ['budgets'],
    'config': ['config', 'get', 'x'], 'prompt': ['-p', 'hi', '--model', 'offline/default'],
    'repl': [], 'tui': ['tui'],
}
TERMINALS = {'repl': (b'/help', b'/exit\r'), 'tui': (b'bench', b'\x03')}
PROFILES = ('doctor', 'prompt', 'accounts')


def tty(arguments, environment, project, marker, quit_keys, recording):
    begin = time.monotonic()
    with tempfile.TemporaryFile() as report:
        pid, terminal = pty.fork()
        if pid == 0:
            os.chdir(project)
            os.dup2(report.fileno(), 2)
            os.execve('/usr/bin/time', ['time', '-l', '/bin/sh', '-c', 'exec "$@" 2>/dev/tty', 'perf', *arguments], environment)
        fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
        output = bytearray()
        first = None
        try:
            while time.monotonic() - begin < 30:
                if not select.select([terminal], [], [], 0.5)[0]:
                    continue
                try:
                    chunk = os.read(terminal, 65536)
                except OSError as error:
                    if error.errno == errno.EIO:
                        break
                    raise
                if not chunk:
                    break
                output.extend(chunk)
                if first is None and marker in output:
                    first = time.monotonic() - begin
                    os.write(terminal, quit_keys)
            else:
                os.killpg(pid, signal.SIGKILL)
                raise TimeoutError(f'terminal did not exit; see {recording}')
        finally:
            os.close(terminal)
            os.waitpid(pid, 0)
            recording.write_bytes(output)
        if first is None:
            raise RuntimeError(f'terminal never displayed {marker!r}; see {recording}')
        report.seek(0)
        return report.read(), first


def run(directory, name, mode, environment, node, project):
    bundle = directory / 'dist' / 'mao.mjs'
    with tempfile.TemporaryDirectory(dir=directory) as temporary:
        env = environment.copy()
        arguments = [node]
        if mode == 'cold':
            env['NOTRECODE_HOME'] = temporary
        if mode == 'cached':
            env['NODE_COMPILE_CACHE'] = str(directory / 'compile-cache')
        if mode == 'coverage':
            env['NODE_V8_COVERAGE'] = temporary
        if mode == 'profile':
            arguments += ['--cpu-prof', f'--cpu-prof-dir={directory}', f'--cpu-prof-name={name}.cpuprofile']
        arguments += [str(bundle), *COMMANDS[name]]
        if name in TERMINALS:
            marker, quit_keys = TERMINALS[name]
            # Empty installations have no thread title to find on the TUI's first home screen.
            if name == 'tui' and mode == 'cold':
                marker = b'new thread'
            report, elapsed = tty(arguments, env, project, marker, quit_keys, directory / f'{name}.tty')
        else:
            begin = time.monotonic()
            result = subprocess.run(['/usr/bin/time', '-l', *arguments], env=env, cwd=project, capture_output=True, timeout=30)
            elapsed = time.monotonic() - begin
            expected = 1 if name in ('config', 'budgets') else 0
            if result.returncode != expected:
                raise RuntimeError(f'{name}: exit {result.returncode}: {result.stderr.decode()}')
            report = result.stderr
        if mode == 'coverage':
            urls = {script['url'] for file in Path(temporary).glob('*.json') for script in json.loads(file.read_text())['result']
                    if script['url'].startswith('file:')}
            if not urls:
                raise RuntimeError(f'{name}: V8 wrote no coverage')
            (directory / f'{name}.modules').write_text('\n'.join(sorted(urls)) + '\n')
            return len(urls)
        return [int(re.search(rb'(\d+)\s+instructions retired', report)[1]), round(elapsed * 1000, 1)]


def main():
    if len(sys.argv) < 4:
        raise SystemExit(__doc__)
    scratch, mode, *sides = sys.argv[1:]
    names = PROFILES if mode == 'profile' else COMMANDS
    if '--' in sides:
        separator = sides.index('--')
        names = sides[separator + 1:]
        sides = sides[:separator]
    if mode not in ('warm', 'cold', 'cached', 'coverage', 'profile') or not sides or not names or any(name not in COMMANDS for name in names):
        raise SystemExit(__doc__)
    root = Path(scratch).resolve()
    home, project = root / 'home', root / 'project'
    home.mkdir(parents=True, exist_ok=True)
    project.mkdir(exist_ok=True)
    node = shutil.which('node')
    if not node:
        raise SystemExit('Node is required')
    directories = [root / side for side in sides]
    environments = {}
    for directory in directories:
        state = directory / 'home'
        env = {'PATH': os.environ['PATH'], 'HOME': str(home), 'TERM': 'xterm-256color',
               'NOTRECODE_HOME': str(state), 'NOTRECODE_PROJECT': str(project), 'NOTRECODE_SHARED_SERVER': 'off'}
        environments[directory] = env
        if mode != 'cold' and not state.exists():
            bundle = directory / 'dist' / 'mao.mjs'
            for arguments in (['threads', 'new', 'bench'], ['threads', 'list']):
                subprocess.run([node, bundle, *arguments], env=env, cwd=project, check=True, stdout=subprocess.DEVNULL, timeout=30)
    print(subprocess.check_output(['/usr/bin/uptime'], text=True).strip(), flush=True)
    data = {directory: {} for directory in directories}
    for name in names:
        for directory in directories:
            data[directory][name] = []
            if mode == 'cached':
                run(directory, name, mode, environments[directory], node, project)
        for _ in range(5 if mode in ('warm', 'cached', 'cold') else 1):
            for directory in directories:
                data[directory][name].append(run(directory, name, mode, environments[directory], node, project))
        for directory in directories:
            samples = data[directory][name]
            median = statistics.median(samples) if mode == 'coverage' else list(map(statistics.median, zip(*samples)))
            print(directory.name, name, median, flush=True)
    print(subprocess.check_output(['/usr/bin/uptime'], text=True).strip(), flush=True)
    for directory, samples in data.items():
        (directory / f'{mode}.json').write_text(json.dumps(samples) + '\n')


if __name__ == '__main__':
    main()
