import { assert, describe, it } from '@effect/vitest'
import { DockerArgs } from '../src/index.ts'

describe('compute-docker arguments', () => {
  it('passes the token by name only, maps the spec to docker flags and appends the worker flags', () => {
    const args = DockerArgs.runArguments({
      machineId: 'm1',
      spec: { cpu: 2, memoryMb: 512, labels: ['gpu'] },
      url: 'ws://127.0.0.1:7341',
      options: { image: 'unused' },
      image: 'ghcr.io/me/worker:1',
    })
    assert.deepStrictEqual(args, [
      'run',
      '--detach',
      '--name',
      'maocode-compute-m1',
      '--label',
      'maocode.compute=m1',
      '--env',
      'NOTRECODE_ENROLLMENT_TOKEN',
      '--add-host',
      'host.docker.internal:host-gateway',
      '--cpus',
      '2',
      '--memory',
      '512m',
      'ghcr.io/me/worker:1',
      'mao',
      'worker',
      'join',
      'ws://host.docker.internal:7341',
      '--id',
      'm1',
      '--home',
      '/tmp/maocode-worker',
      '--slots',
      '2',
      '--tools',
      'node',
      '--labels',
      'gpu',
    ])
  })

  it('rewrites only loopback coordinator URLs, and keeps them with hostAlias null', () => {
    assert.strictEqual(DockerArgs.containerUrl('ws://localhost:1/x', 'host.docker.internal'), 'ws://host.docker.internal:1/x')
    assert.strictEqual(DockerArgs.containerUrl('ws://10.0.0.2:1', 'host.docker.internal'), 'ws://10.0.0.2:1')
    assert.strictEqual(DockerArgs.containerUrl('ws://127.0.0.1:1', null), 'ws://127.0.0.1:1')
    const kept = DockerArgs.runArguments({ machineId: 'm', spec: {}, url: 'ws://127.0.0.1:1', options: { hostAlias: null }, image: 'i' })
    assert.notInclude(kept, '--add-host')
  })
})
