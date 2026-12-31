import type { ForgeLinks } from '../../src/domain/forge-links.ts'

export const githubForgeLinks: ForgeLinks = {
  pullRequestAddress: {
    pattern: '^\\/([^/\\s]+)\\/([^/\\s]+)\\/pull\\/([1-9]\\d*)\\/?$',
    flags: 'u',
  },
  pullRequestFilesAddress: {
    pattern: '^\\/([^/\\s]+)\\/([^/\\s]+)\\/pull\\/([1-9]\\d*)\\/(files|changes)\\/?$',
    flags: 'u',
  },
  remarkAnchors: [
    { pattern: '^issuecomment-([1-9]\\d*)$', flags: 'iu', prefix: 'issuecomment-', use: 'anchor', remark: 'comment' },
    { pattern: '^pullrequestreview-([1-9]\\d*)$', flags: 'iu', prefix: 'pullrequestreview-', use: 'anchor', remark: 'review' },
    { pattern: '^discussion_r([1-9]\\d*)$', flags: 'iu', prefix: 'discussion_r', use: 'anchor', remark: 'line' },
    { pattern: '^r([1-9]\\d*)$', flags: 'iu', prefix: 'discussion_r', use: 'line', remark: 'line' },
  ],
}
