import '../../support/no-network.ts'
import { describe, expect, it } from '@effect/vitest'
import { Option } from 'effect'
import { prCockpitUiContributions } from '../../../src/ui-metadata.ts'
import { PULL_REQUEST_PANEL_KIND } from '../../../src/contracts/pr-cockpit-panels.ts'
import { makePullRequestTarget } from '../../support/pull-request-fixtures.ts'
import {
  readPullRequestPanelParams,
  readPullRequestPanelRemark,
  writePullRequestPanelParams,
} from '../../../src/ui/pull-request-detail/pull-request-panel-params.ts'

describe('Pull request panel params', () => {
  it('writes a pull request as its instance key and its three parts, all text, and reads it back', () => {
    const target = makePullRequestTarget(7)
    const params = writePullRequestPanelParams(target)

    expect(params).toEqual({ pullRequest: 'github.com/octo-org/octo-repo#7', host: 'github.com', repository: 'octo-org/octo-repo', number: '7' })
    expect('remark' in params).toBe(false)
    expect(readPullRequestPanelParams(params)).toEqual(Option.some(target))
  })

  it('writes a canonical remark and reads only a short harmless token from params', () => {
    const target = makePullRequestTarget(7)
    expect(writePullRequestPanelParams(target, 'discussion_r12')).toMatchObject({ remark: 'discussion_r12' })
    expect(readPullRequestPanelRemark({ remark: 'discussion_r12' })).toBe('discussion_r12')
    expect(readPullRequestPanelRemark({ remark: 'ISSUECOMMENT-4' })).toBe('ISSUECOMMENT-4')
    expect(readPullRequestPanelRemark({ remark: 'unknown' })).toBe('unknown')
    expect(readPullRequestPanelRemark({ remark: 'a'.repeat(100) })).toBe('a'.repeat(100))
    expect(readPullRequestPanelRemark({ remark: 'a'.repeat(101) })).toBeNull()
    expect(readPullRequestPanelRemark({ remark: '#discussion_r123' })).toBeNull()
    expect(readPullRequestPanelRemark({ remark: 'a/b' })).toBeNull()
    expect(readPullRequestPanelRemark({ remark: '' })).toBeNull()
    expect(readPullRequestPanelRemark({})).toBeNull()
  })

  it('is not retargeted on every open and names remark as a panel param', () => {
    const kind = prCockpitUiContributions.find(entry => entry._tag === 'PanelKind' && entry.id === PULL_REQUEST_PANEL_KIND)
    expect(kind?._tag).toBe('PanelKind')
    if (kind?._tag !== 'PanelKind') {
      return
    }
    expect('retargets' in kind).toBe(false)
    expect(kind.params).toContain('remark')
    expect(kind.instanceKey).toBe('pullRequest')
  })

  it('reads nothing from params that do not name one pull request', () => {
    expect(readPullRequestPanelParams({})).toEqual(Option.none())
    expect(readPullRequestPanelParams({ host: 'github.com', repository: 'octo-org/octo-repo', number: 'seven' })).toEqual(Option.none())
    expect(readPullRequestPanelParams({ host: 'github.com', repository: 'octo-repo', number: '7' })).toEqual(Option.none())
    expect(readPullRequestPanelParams({ host: 'github.com', repository: 'octo-org/octo-repo', number: '0' })).toEqual(Option.none())
  })
})
