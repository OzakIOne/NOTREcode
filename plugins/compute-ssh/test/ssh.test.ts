import { assert, describe, it } from '@effect/vitest'
import { Shell } from '@maocode/compute/shell'
import { Ssh } from '@maocode/compute/ssh'
import { SshScripts } from '../src/index.ts'

describe('compute-ssh scripts', () => {
  it('reads the token from stdin into the environment and quotes every word of the worker command', () => {
    const script = SshScripts.start({ home: "/srv/it's here", command: ['mao', 'worker', 'join', 'ws://h:1'], flags: ['--labels', 'a;rm -rf /'] })
    assert.include(script, `cd '/srv/it'"'"'s here' || exit 1`)
    assert.include(script, 'IFS= read -r NOTRECODE_ENROLLMENT_TOKEN || exit 1')
    assert.include(script, `exec 'mao' 'worker' 'join' 'ws://h:1' '--labels' 'a;rm -rf /'`)
    assert.notInclude(script, 'NOTRECODE_ENROLLMENT_TOKEN=')
  })

  /**
   * plans/17 CP2, the token half: ssh's stdin is the token's only route, on this side and on the host's. Both command
   * lines a person or `ps` can read — ssh's own arguments and the remote script the host runs — name the variable in the
   * one place that reads it and the one that exports it; the words the worker is executed with carry neither.
   */
  it('keeps the enrollment token on stdin alone: neither ssh arguments nor the worker command name it', () => {
    const script = SshScripts.start({ home: '/srv/m1', command: ['mao', 'worker', 'join', 'ws://h:1'], flags: ['--id', 'm1', '--home', '.'] })
    const argv = Ssh.args({ host: { name: 'box', target: 'me@box', port: 2222 }, connectTimeoutSeconds: 10, script })
    // ssh gets one word per flag and the script as its last: the whole argv is fixed here, so a value can only ride it
    // as a new word, and no word carries the variable's value (`ps` shows exactly these words).
    assert.deepStrictEqual(argv, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-p', '2222', 'me@box', script])
    assert.notInclude(argv.join(' '), 'NOTRECODE_ENROLLMENT_TOKEN=')
    // The remote side: the read and the export are the only lines that name it, and the executed command is untouched.
    const naming = script.split('\n').filter(line => line.includes('NOTRECODE_ENROLLMENT_TOKEN'))
    assert.deepStrictEqual(naming, ['IFS= read -r NOTRECODE_ENROLLMENT_TOKEN || exit 1', 'export NOTRECODE_ENROLLMENT_TOKEN'])
    const executed = script.split('\n').filter(line => line.includes('exec '))
    assert.deepStrictEqual(executed, [`( trap '' HUP; exec 'mao' 'worker' 'join' 'ws://h:1' '--id' 'm1' '--home' '.' ) </dev/null >worker.log 2>&1 &`])
    // And stopping the machine has no token to name at all.
    assert.notInclude(SshScripts.stop('/srv/m1'), 'NOTRECODE_ENROLLMENT_TOKEN')
  })

  it('stops the worker by its pid file and removes only the machine directory', () => {
    assert.strictEqual(
      SshScripts.stop('/srv/m1'),
      `if [ -f '/srv/m1/worker.pid' ]; then read -r pid < '/srv/m1/worker.pid'; kill "$pid" 2>/dev/null; fi\n/bin/rm -rf '/srv/m1'`,
    )
    assert.strictEqual(Shell.quote(''), "''")
  })
})
