import '../support/no-network.ts'
import { describe, expect, it } from '@effect/vitest'
import type { ForgeLinks } from '../../src/domain/forge-links.ts'
import { ForgeHost } from '../../src/domain/forge-repository.ts'
import { PullRequestNumber } from '../../src/domain/pull-request.ts'
import { PullRequestTarget } from '../../src/domain/pull-request-target.ts'
import { githubForgeLinks } from '../support/forge-links-fixtures.ts'
import { makePullRequestTarget } from '../support/pull-request-fixtures.ts'
import { parsePullRequestRemarkLink, parseRemarkAnchor, remarkAnchorOfUrl } from '../../src/domain/pull-request-remark-link.ts'

const target = makePullRequestTarget(7)
const host = target.host
const base = 'https://github.com/octo-org/octo-repo/pull/7'

describe('links to pull requests and their remarks', () => {
  it('reads a plain pull request and its issue comment, review and discussion anchors', () => {
    expect(parsePullRequestRemarkLink(base, host, githubForgeLinks)).toEqual({ target, remark: null })
    expect(parsePullRequestRemarkLink(`${base}/`, host, githubForgeLinks)).toEqual({ target, remark: null })
    expect(parsePullRequestRemarkLink(`${base}#issuecomment-123`, host, githubForgeLinks)).toEqual({ target, remark: 'issuecomment-123' })
    expect(parsePullRequestRemarkLink(`${base}#pullrequestreview-45`, host, githubForgeLinks)).toEqual({ target, remark: 'pullrequestreview-45' })
    expect(parsePullRequestRemarkLink(`${base}#discussion_r67`, host, githubForgeLinks)).toEqual({ target, remark: 'discussion_r67' })
    expect(parsePullRequestRemarkLink(`${base}/files#r89`, host, githubForgeLinks)).toEqual({ target, remark: 'discussion_r89' })
    expect(parsePullRequestRemarkLink(`${base}/changes#r90`, host, githubForgeLinks)).toEqual({ target, remark: 'discussion_r90' })
    expect(parsePullRequestRemarkLink('http://github.com/octo-org/octo-repo/pull/7', host, githubForgeLinks)).toEqual({ target, remark: null })
    expect(parsePullRequestRemarkLink(`${base}?w=1`, host, githubForgeLinks)).toEqual({ target, remark: null })
  })

  it('compares the host and names without case, and reads anchors without case', () => {
    expect(parsePullRequestRemarkLink('https://GitHub.Com/Octo-Org/Octo-Repo/pull/7#ISSUEcomment-123', host, githubForgeLinks)).toEqual({
      target,
      remark: 'issuecomment-123',
    })
    expect(parsePullRequestRemarkLink(`${base}#Discussion_R67`, host, githubForgeLinks)).toEqual({ target, remark: 'discussion_r67' })
    expect(parsePullRequestRemarkLink(`${base}/files#R89`, host, githubForgeLinks)).toEqual({ target, remark: 'discussion_r89' })
  })

  it('never treats another site, lookalike host, issue, other tab or anchor as a pull request remark', () => {
    expect(parsePullRequestRemarkLink('https://gitlab.com/octo-org/octo-repo/pull/7', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://github.com.evil.test/octo-org/octo-repo/pull/7', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://evil.test/github.com/octo-org/octo-repo/pull/7', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://www.github.com/octo-org/octo-repo/pull/7', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://user@github.com/octo-org/octo-repo/pull/7', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://github.com:8443/octo-org/octo-repo/pull/7', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('javascript:alert(1)', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://github.com/octo-org/octo-repo/issues/7', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://github.com/octo-org/octo-repo/pull/7/commits', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://github.com/octo-org/octo-repo/pull/7/files', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://github.com/octo-org/octo-repo/pull/7/changes', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://github.com/octo-org/octo-repo/pull/7/files#diff-abc', host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink(`${base}#diff-abc`, host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink(`${base}#event-123`, host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink(`${base}#r89`, host, githubForgeLinks)).toBeNull()
    expect(parsePullRequestRemarkLink(`${base}/files#discussion_r89`, host, githubForgeLinks)).toBeNull()
  })

  it('refuses a broken or incomplete address', () => {
    for (const address of [
      '',
      'not a link',
      'https://github.com/octo-org/octo-repo/pull/',
      'https://github.com/octo-org/octo-repo/pull/0',
      'https://github.com/octo-org/octo-repo/pull/seven',
      'https://github.com/octo-org/octo-repo/pull/7/extra',
      'https://github.com/octo-org/pull/7',
      'https://github.com/octo-org/octo-repo/pull/7#issuecomment-',
      'https://github.com/octo-org/octo-repo/pull/7#discussion_r0',
      'https://github.com/octo-org/octo-repo/pull/7/files#r',
      'https://github.com/octo-org/octo-repo/pull/7/files#r0',
    ]) {
      expect(parsePullRequestRemarkLink(address, host, githubForgeLinks)).toBeNull()
    }
  })

  it('recognises only the known remark anchors in a panel parameter, canonical lowercase', () => {
    expect(parseRemarkAnchor('discussion_r123', githubForgeLinks)).toBe('discussion_r123')
    expect(parseRemarkAnchor('ISSUECOMMENT-4', githubForgeLinks)).toBe('issuecomment-4')
    expect(parseRemarkAnchor('pullrequestreview-9', githubForgeLinks)).toBe('pullrequestreview-9')
    expect(parseRemarkAnchor('r123', githubForgeLinks)).toBeNull()
    expect(parseRemarkAnchor('#discussion_r123', githubForgeLinks)).toBeNull()
    expect(parseRemarkAnchor('discussion_r0', githubForgeLinks)).toBeNull()
    expect(parseRemarkAnchor('event-1', githubForgeLinks)).toBeNull()
    expect(parseRemarkAnchor('', githubForgeLinks)).toBeNull()
  })

  it('reads the anchor of a remark url, including diff line anchors', () => {
    expect(remarkAnchorOfUrl(`${base}#issuecomment-12`, host, githubForgeLinks)).toBe('issuecomment-12')
    expect(remarkAnchorOfUrl(`${base}#pullrequestreview-34`, host, githubForgeLinks)).toBe('pullrequestreview-34')
    expect(remarkAnchorOfUrl(`${base}#discussion_r56`, host, githubForgeLinks)).toBe('discussion_r56')
    expect(remarkAnchorOfUrl(`${base}/files#r56`, host, githubForgeLinks)).toBe('discussion_r56')
    expect(remarkAnchorOfUrl(`${base}/changes#r56`, host, githubForgeLinks)).toBe('discussion_r56')
    expect(remarkAnchorOfUrl(`${base}#diff-abc`, host, githubForgeLinks)).toBeNull()
    expect(remarkAnchorOfUrl('', host, githubForgeLinks)).toBeNull()
  })

  it('recognises another host only with its own address shape and links', () => {
    const codeyardHost = ForgeHost.make('codeyard.example')
    const codeyardLinks: ForgeLinks = {
      pullRequestAddress: { pattern: '^/team/([^/\\s]+)/([^/\\s]+)/mr/([1-9]\\d*)/?$', flags: 'u' },
      pullRequestFilesAddress: { pattern: '^/team/([^/\\s]+)/([^/\\s]+)/mr/([1-9]\\d*)/diff/?$', flags: 'u' },
      remarkAnchors: [
        { pattern: '^note-([1-9]\\d*)$', flags: 'iu', prefix: 'note-', use: 'anchor', remark: 'comment' },
        { pattern: '^check-([1-9]\\d*)$', flags: 'iu', prefix: 'check-', use: 'anchor', remark: 'review' },
        { pattern: '^line-([1-9]\\d*)$', flags: 'iu', prefix: 'line-', use: 'anchor', remark: 'line' },
        { pattern: '^l([1-9]\\d*)$', flags: 'iu', prefix: 'line-', use: 'line', remark: 'line' },
      ],
    }
    const codeyardTarget = PullRequestTarget.make({ host: codeyardHost, repository: 'octo-org/octo-repo', number: PullRequestNumber.make(7) })
    expect(parsePullRequestRemarkLink('https://codeyard.example/team/octo-org/octo-repo/mr/7#NOTE-4', codeyardHost, codeyardLinks)).toEqual({
      target: codeyardTarget,
      remark: 'note-4',
    })
    expect(parsePullRequestRemarkLink('https://codeyard.example/team/octo-org/octo-repo/mr/7/diff#L12', codeyardHost, codeyardLinks)).toEqual({
      target: codeyardTarget,
      remark: 'line-12',
    })
    expect(parseRemarkAnchor('CHECK-9', codeyardLinks)).toBe('check-9')
    expect(remarkAnchorOfUrl('https://codeyard.example/team/octo-org/octo-repo/mr/7#note-4', codeyardHost, codeyardLinks)).toBe('note-4')
    expect(parsePullRequestRemarkLink(base, codeyardHost, codeyardLinks)).toBeNull()
    expect(parsePullRequestRemarkLink('https://github.com/octo-org/octo-repo/pull/7', codeyardHost, codeyardLinks)).toBeNull()
  })

  it('treats a pattern that does not compile as no link', () => {
    const brokenLinks: ForgeLinks = {
      ...githubForgeLinks,
      pullRequestAddress: { pattern: '(', flags: 'u' },
      remarkAnchors: [{ ...githubForgeLinks.remarkAnchors[0]!, pattern: '(' }],
    }
    expect(parsePullRequestRemarkLink(base, host, brokenLinks)).toBeNull()
    expect(parseRemarkAnchor('issuecomment-1', brokenLinks)).toBeNull()
    expect(remarkAnchorOfUrl(`${base}#issuecomment-1`, host, brokenLinks)).toBeNull()
  })
})
