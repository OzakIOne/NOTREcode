import { assert, describe, it } from '@effect/vitest'
import { parseReport } from '../detached.ts'

// f7fst8jc. Only synced and module start are observed today. The two intermediate
// events below are synthetic probes to distinguish otherwise identical reports.
const startup = (project: string, probes: readonly string[], files: readonly string[]) => {
  const part = parseReport('worker', ['state running', `project ${project}`, 'event picked\t1000', 'event synced\t10000', ...probes, ...files].join('\n'))
  const synced = part.events.get('synced')
  const launch = part.events.get('launch')
  const ready = part.events.get('reporterReady')
  const first = Math.min(...part.results.filter(file => file.state === 'started').map(file => file.at))
  if (synced === undefined || !Number.isFinite(first) || first < synced) return undefined
  const total = first - synced
  if (launch === undefined || ready === undefined || !(synced <= launch && launch <= ready && ready <= first)) return { total }
  return { total, host: launch - synced, runner: ready - launch, modules: first - ready }
}

describe('detached startup evidence', () => {
  const start = '@@notre-file {"file":"a.test.ts","state":"started","at":196000}'
  const end = '@@notre-file {"file":"a.test.ts","state":"passed","at":201000,"ms":5000}'

  it('distinguishes two synthetic causes of the same 186 second system interval only with probes', () => {
    assert.deepStrictEqual(startup('system', [], [start, end]), { total: 186000 })
    const split = (ready: number) => startup('system', ['event launch\t11000', `event reporterReady\t${ready}`], [start, end])
    assert.deepStrictEqual(split(195000), { total: 186000, host: 1000, runner: 184000, modules: 1000 })
    assert.deepStrictEqual(split(12000), { total: 186000, host: 1000, runner: 1000, modules: 184000 })
  })

  it('uses the earliest unit start and leaves reversed probes unattributed', () => {
    const early = '@@notre-file {"file":"b.test.ts","state":"started","at":12000}'
    assert.deepStrictEqual(startup('unit', ['event launch\t11500', 'event reporterReady\t11000'], [start, early]), { total: 2000 })
  })

  it('cannot infer a start from a completion or a marker repeated in the log tail', () => {
    assert.isUndefined(startup('unit', [], [end, '@@log', start]))
  })
})
