import { assert, describe, it } from '@effect/vitest'
import { parseRemoteWorkers, parseWorkerList, parseWorkersFile } from '../worker.ts'

describe('the workers a run enrolls', () => {
  it('refuses to invent one: nothing configured names no machine and says where to put one', () => {
    const parsed = parseRemoteWorkers({ workers: '', worker: '', ssh: '', file: undefined })
    assert.equal(parsed._tag, 'Unconfigured')
    const hint = parsed._tag === 'Unconfigured' ? parsed.hint : ''
    assert.include(hint, 'NOTRECODE_TEST_REMOTE_WORKERS')
    assert.include(hint, 'mkdir -p .maocode && echo \'{"workers":[{"name":"<host>","ssh":"<user@host>"}]}\' > .maocode/test-workers.json')
    assert.notInclude(hint, '\n', 'one line to copy')
  })

  it('keeps the one-worker pair working and refuses half of it', () => {
    assert.deepEqual(parseRemoteWorkers({ workers: '', worker: 'worker-b', ssh: 'worker-b-lan', file: undefined }), {
      _tag: 'Workers',
      workers: [{ workerId: 'worker-b', sshTarget: 'worker-b-lan', slots: 2 }],
    })
    const noTarget = parseRemoteWorkers({ workers: '', worker: 'worker-b', ssh: '', file: undefined })
    assert.equal(noTarget._tag, 'Invalid')
    assert.include(noTarget._tag === 'Invalid' ? noTarget.message : '', 'NOTRECODE_TEST_REMOTE_SSH is not')

    const noName = parseRemoteWorkers({ workers: '', worker: '', ssh: 'you@worker-b', file: undefined })
    assert.equal(noName._tag, 'Invalid')
    assert.include(noName._tag === 'Invalid' ? noName.message : '', 'NOTRECODE_TEST_REMOTE_WORKER is not')
  })

  it('reads several workers from name=ssh-target pairs, in order', () => {
    assert.deepEqual(parseRemoteWorkers({ workers: ' worker-a=you@worker-a , worker-b=worker-b ', worker: 'ignored', ssh: 'ignored', file: undefined }), {
      _tag: 'Workers',
      workers: [
        { workerId: 'worker-a', sshTarget: 'you@worker-a', slots: 2 },
        { workerId: 'worker-b', sshTarget: 'worker-b', slots: 2 },
      ],
    })
  })

  it('refuses a pair without a target, a repeated name and an unusable name', () => {
    const noTarget = parseWorkerList('worker-b')
    assert.equal(noTarget._tag, 'Invalid')
    assert.include(noTarget._tag === 'Invalid' ? noTarget.message : '', 'names no ssh target')

    const repeated = parseWorkerList('worker-b=worker-b,worker-b=worker-b')
    assert.equal(repeated._tag, 'Invalid')
    assert.include(repeated._tag === 'Invalid' ? repeated.message : '', 'names "worker-b" twice')

    const unusable = parseWorkerList(' worker-b=worker-b,worker b=x')
    assert.equal(unusable._tag, 'Invalid')
    assert.include(unusable._tag === 'Invalid' ? unusable.message : '', 'unusable worker')
  })

  it('reads the untracked file, and says so when it is not that list', () => {
    assert.deepEqual(parseRemoteWorkers({ workers: '', worker: '', ssh: '', file: '{"workers":[{"name":"worker-a","ssh":"you@worker-a"}]}' }), {
      _tag: 'Workers',
      workers: [{ workerId: 'worker-a', sshTarget: 'you@worker-a', slots: 2 }],
    })

    const notJson = parseWorkersFile('worker-a=you@worker-a')
    assert.equal(notJson._tag, 'Invalid')
    assert.include(notJson._tag === 'Invalid' ? notJson.message : '', '.maocode/test-workers.json is not a list of workers')

    const empty = parseWorkersFile('{"workers":[]}')
    assert.equal(empty._tag, 'Invalid')
    assert.include(empty._tag === 'Invalid' ? empty.message : '', 'names no worker')
  })

  it('reads how many runs at once a worker takes from the file, and refuses a slot count that is not 1 to 16', () => {
    assert.deepEqual(parseWorkersFile('{"workers":[{"name":"cachyos","ssh":"you@cachyos","slots":1}]}'), {
      _tag: 'Workers',
      workers: [{ workerId: 'cachyos', sshTarget: 'you@cachyos', slots: 1 }],
    })
    const zero = parseWorkersFile('{"workers":[{"name":"cachyos","ssh":"you@cachyos","slots":0}]}')
    assert.equal(zero._tag, 'Invalid')
    assert.include(zero._tag === 'Invalid' ? zero.message : '', 'slots')
  })

  it('lets the environment win over the file', () => {
    assert.deepEqual(
      parseRemoteWorkers({
        workers: 'worker-c=worker-c',
        worker: '',
        ssh: '',
        file: '{"workers":[{"name":"worker-a","ssh":"you@worker-a"}]}',
      }),
      { _tag: 'Workers', workers: [{ workerId: 'worker-c', sshTarget: 'worker-c', slots: 2 }] },
    )
  })
})
