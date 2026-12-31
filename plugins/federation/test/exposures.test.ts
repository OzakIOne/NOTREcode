import { assert, describe, it } from '@effect/vitest'
import { federationExposures } from '../src/exposures.ts'

/** The entries naming one operation. */
const entriesOf = (operation: string) => federationExposures.filter(each => each._tag !== 'Resource' && each.operation === operation)

describe('the federation exposures', () => {
  it('the kept list of remote threads is a tool with its own command', () => {
    const [cached] = entriesOf('federation.remoteThreads.cached')
    assert.strictEqual(cached?._tag, 'Tool')
    assert.deepStrictEqual(cached?._tag === 'Tool' ? cached.cli?.path : undefined, ['federation', 'threads', 'cached'])
  })

  it('the recorder stays a seam, and says why', () => {
    const [record] = entriesOf('federation.remoteThreads.record')
    assert.strictEqual(record?._tag, 'Internal')
    assert.match(record?._tag === 'Internal' ? record.reason : '', /team\.feed/u)
  })
})
