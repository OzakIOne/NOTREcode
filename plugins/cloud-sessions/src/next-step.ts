import type { AccountView } from '@notrecode/ai-accounts/contracts'
import type { CloudSession } from './contracts.ts'

interface NextStep {
  readonly canSend: boolean
  readonly next: string
}

/** Why the account a session is tied to cannot send now; null when nothing known speaks against it. */
const accountProblem = (session: CloudSession, accounts: ReadonlyArray<AccountView> | null): string | null => {
  const only = 'This session takes messages from that account only.'
  if (accounts === null) return `Whether ${session.account} is signed in could not be read: check that the ai-accounts plugin is on. ${only}`
  const view = accounts.find(each => each.account.id === session.account)
  if (view === undefined) return `The account ${session.account} is not on this installation any more: add it again with that id. ${only}`
  if (!view.account.enabled) return `The account ${session.account} is turned off: turn it on again. ${only}`

  return view.auth?.state === 'unauthenticated' ? `The account ${session.account} is signed out: sign in to it again. ${only}` : null
}

/** How a person opens the session at its provider. */
const opening = (session: CloudSession): string => {
  if (session.url !== null) return `open ${session.url}`
  if (session.remote === null) return `look for the session in the ${session.provider === 'codex' ? 'Codex' : 'Claude Code'} list of ${session.account}`

  return session.provider === 'codex'
    ? `run \`codex resume ${session.remote} --cloud\` signed in as ${session.account}`
    : `open the session ${session.remote} on claude.ai/code signed in as ${session.account}`
}

const answer = (session: CloudSession, found: string) => `then \`notre cloud check ${session.id} --found ${found}\``

/** The one thing to do next. A doubtful session offers a check and nothing else: sending again could do the work twice. */
export const nextStep = (session: CloudSession, accounts: ReadonlyArray<AccountView> | null): NextStep => {
  switch (session.state) {
    case 'sending':
    case 'running':
      return { canSend: false, next: 'Wait: the turn is followed here.' }
    case 'unsure':
      return {
        canSend: false,
        next: `Check first, the message may have arrived: ${opening(session)}, ${answer(session, '<running|ended|not-there>')}. Nothing is sent again by itself.`,
      }
    case 'unfollowed':
      return { canSend: false, next: `The turn may still be running: ${opening(session)}, ${answer(session, 'ended')} once it is over.` }
    case 'waiting':
      return { canSend: false, next: `It waits for you: ${opening(session)} and answer there, ${answer(session, '<running|ended>')}.` }
    case 'stop-asked':
      return { canSend: false, next: `The stop is not confirmed: ${opening(session)}, ${answer(session, '<running|ended>')}.` }
    case 'finished':
    case 'failed':
    case 'not-sent': {
      const problem = accountProblem(session, accounts)

      return problem === null ? { canSend: true, next: 'Nothing to settle: its last turn is over.' } : { canSend: false, next: problem }
    }
  }
}
