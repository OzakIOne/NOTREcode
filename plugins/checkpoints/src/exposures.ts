import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** A thread id argument that falls back to the thread of the agent turn the command runs in. */
const threadArgument = (field: string) => ({ field, env: 'NOTRE_THREAD_ID' })

/** The harness catalog’s checkpoints rows, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  { _tag: 'Tool', operation: 'checkpoints.create' },

  {
    _tag: 'Tool',
    operation: 'checkpoints.list',
    cli: { capabilities: ['tools', 'workspace', 'checkpoints'], flags: { threadId: 'thread' }, positional: [threadArgument('threadId')] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: '',
          lines: [
            '{id}\t{createdAt|time}\tseq {messageSeq}\t[[{kind|map:jj=1,*=|guard}jj {jjChangeId|head:12}]][[{kind|map:jj=,*=1|guard}{fileCount} files]][[{kind|map:jj=,*=1|guard}{truncated|yes: (truncated)}]][[\t{label}]]',
          ],
          empty: 'no checkpoints yet; one is taken at the start of every agent turn.',
        },
      ],
    },
  },

  {
    _tag: 'Tool',
    operation: 'checkpoints.diff',
    cli: {
      capabilities: ['tools', 'workspace', 'checkpoints'],
      flags: { checkpointId: 'checkpoint', 'since.message': 'since-message', 'since.turn': 'since-turn', threadId: 'thread' },
      positional: [threadArgument('threadId')],
    },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: 'files',
          lines: ['{change|pad:9}{path|pad:32}\t+{additions|default:?}\t-{deletions|default:?}'],
          empty: 'no file changed since this checkpoint.',
        },
        { status: '{truncated|yes:more files changed than one page shows.}' },
        { status: '{patchTruncated|yes:the patch hit the maxBytes bound or a file was too large to diff; raise --max-bytes or narrow the range.}' },
        '{patch}',
        '{conversation.newMessages}{conversation.truncated|yes:+} message(s) after seq {messageSeq}',
      ],
    },
  },

  { _tag: 'Tool', operation: 'checkpoints.rewind', destructive: true },
]
