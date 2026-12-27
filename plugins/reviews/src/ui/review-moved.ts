import { threadChanged } from '@notrecode/threads/latest-messages'
import { Stream } from 'effect'
import { reviewPartKind } from '../contracts.ts'

/** A message carrying a review card part (in the snapshot or as it arrives) means the thread's newest review moved. */
export const reviewMoved = (threadId: string) =>
  threadChanged({
    thread: threadId,
    changes: event =>
      (event._tag === 'Snapshot' ? event.messages : [event.message]).some(message =>
        message.parts.some(part => part._tag === 'Extension' && part.kind === reviewPartKind),
      ),
  }).pipe(Stream.catchCause(() => Stream.empty))
