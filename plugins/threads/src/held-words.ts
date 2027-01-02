/**
 * What a row, its card and the status bar say while a thread's run only a person can go on with, in its own project
 * (`waitingOn: 'held'`): its settings are not applied here. A hold only trust asks for is the whole wait, so it names
 * trust instead (`threads.facts` `heldUntrusted`). In its own module because the page's first load reads it, and
 * `thread-sections.ts` is not part of that load.
 */
export const heldWords = (untrusted: boolean | undefined): string => (untrusted ? 'Waits for you: project not trusted' : 'Waits for you: run it in its project')
