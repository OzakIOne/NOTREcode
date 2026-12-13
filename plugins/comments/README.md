# @notrecode/comments

People's comments on a thread's messages (multiplayer M7, [plans/work/multiplayer.md](../../plans/work/multiplayer.md)):
a discussion anchored on one message, replies under it, Resolve and Reopen, and `@name` mentions that reach the person's
inbox. Comments are for the people sharing a thread: they live in this plugin's own SQLite table, never in the thread's
messages, so the agent's context, which is built from messages, never reads them.

| Operation          | What it does                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `comments.list`    | A thread's comments, oldest first (`message` narrows to one message), and whether the caller may comment. |
| `comments.watch`   | The same, then all of them again after every change.                                                      |
| `comments.add`     | A new discussion on a message, or a reply when `replyTo` names a comment of it.                           |
| `comments.resolve` | Resolves (`resolved: true`) or reopens a discussion, named by any of its comments.                        |

Discussions are one level deep, as Linear's: a reply to a reply joins the discussion's first comment. Each comment keeps
the anchored message's words as its excerpt and its author's name at the time it was written (`participants.resolve`,
decision D23), so a rename never rewrites who said what. Nothing is deleted: a resolved discussion stays readable and
reopens.

Rights: with the members plugin, `comments.list` and `comments.watch` need `read` on the thread and `comments.add` and
`comments.resolve` need `comment`, which commenters (an invitation's default for a named person, D17) and members hold
and viewers do not. `canComment` in every answer says which, so a page draws Comment only for someone who may use it.
Without the members plugin nobody is refused. The anchored message is read through `messages.list` as the caller, so a
caller who cannot read the thread cannot comment on it either way.

Mentions: `@notrecode/comments/mentions` is an observer of `comments.add` the runtime hands the inbox (`mentionObservers`),
so neither plugin imports the other; the inbox gives every participant a comment mentions (`@id` or a directory name,
resolved like a message's mentions) a `mentioned` row on that thread titled "Lee mentioned you in a comment"; the commenter
never gets one.

Not yet: anchors on tool calls and diff lines with Outdated marks (M13), notifications for replies, "Quote in message",
editing a comment.

## Design

A comment anchors to a whole message, with its words kept as an excerpt (Linear's selection quote; text-range and
diff-line anchors are later). Comment sits beside the message's Copy, on hover on a desktop and always on a phone; an
open-discussion count keeps the row's actions visible (Linear's reply count). The popover follows Figma's: the excerpt on
top, the discussion, one reply field at the foot, a sheet on a phone. One level of replies (Linear); Resolve and Reopen
(GitHub), nothing deleted; mentions reuse the message mention resolver and inbox row; the members plugin guards
`comments.add` and `resolve` with the `comment` right (Docs' and Notion's commenter role). Not copied: canvas pins,
email digests, editing or deleting a comment.
