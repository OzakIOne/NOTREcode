import { assert, describe, it } from '@effect/vitest'
import { signalWatches } from '../rules/signal-watches.ts'
import { judgeSignalWatches } from '../signal-watch-verdict.ts'

const scan = (text: string) => signalWatches.scan({ path: 'plugins/x/src/ui/x.ts', text })

describe('signal watches', () => {
  it('counts a direct follow of a watch that only signals, by constant or by id', () => {
    assert.deepStrictEqual(scan('client.stream(configChanges, {})\nclient.stream(\n  inboxChanges,\n  {},\n)'), { direct: 2, unmarked: [] })
    assert.deepStrictEqual(scan("client.stream(encodedOperation('ui.threadBandsChanges', 'subscription'), {})"), { direct: 1, unmarked: [] })
  })

  it('lets a view follow a watch that sends its state first, and the shared feed', () => {
    assert.isUndefined(scan('client.stream(goalsWatch, { threadId })'))
    assert.isUndefined(scan("changeSignals({ watch: ['backlog.watch'], settings: () => true })"))
  })

  it('tells a run or an agent stream that resumes from one that holds no cursor yet', () => {
    assert.isUndefined(scan('client.stream(runsWatch, { runId })\nclient.stream(agentEvents, { threadId }, options)'))
    assert.deepStrictEqual(scan('client.stream(runsWatch, { threadId, fromNow: true })\nclient.stream(agentEvents, { threadId })'), {
      direct: 2,
      unmarked: [],
    })
  })

  it('lets the thread list turn steps follow directly only while they correct their rows on a reconnect', () => {
    const steps = (text: string) => signalWatches.scan({ path: 'apps/web/src/web/shell/turn-steps.ts', text })
    assert.isUndefined(steps('client.stream(webServerTurns, {})\nConnection.returns(client)'))
    assert.deepStrictEqual(steps('client.stream(webServerTurns, {})'), { direct: 1, unmarked: [] })
    assert.deepStrictEqual(scan('client.stream(webServerTurns, {})\nConnection.returns(client)'), { direct: 1, unmarked: [] })
  })

  it('names a watch nobody marked', () => {
    assert.deepStrictEqual(scan('client.stream(newWatch, {})'), { direct: 0, unmarked: ['newWatch'] })
  })

  it('refuses an unmarked watch and a direct follow', () => {
    const refused = judgeSignalWatches(
      new Map([
        ['a.ts', { direct: 1, unmarked: [] }],
        ['b.ts', { direct: 0, unmarked: ['newWatch'] }],
      ]),
    )
    assert.deepStrictEqual(
      refused.map(offense => offense.message.split(' ', 3).join(' ')),
      ['a.ts follows 1', 'b.ts follows newWatch,'],
    )
    assert.deepStrictEqual(judgeSignalWatches(new Map()), [])
  })
})
