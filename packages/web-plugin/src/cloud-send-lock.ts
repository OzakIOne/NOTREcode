/**
 * The rules behind the Codex sheet's one button, kept apart from the view so a unit test can read them. A plan is good for
 * one set of fields only: the key is the environment and the clone path as the plan was asked for. Editing either clears the
 * plan, and a plan that arrives late for older fields is ignored, so Send is never enabled against a plan the person did not
 * see. A recorded session is never sent again from this sheet: an unsure one waits for a person's check on the provider.
 */

/** The fields a plan answers for: the environment, the clone path (trimmed) and the exact message that will be sent. */
export const planKeyOf = (environment: string, clone: string, message: string): string => `${environment.trim()}\n${clone.trim()}\n${message}`

/** The session states a person must check on the provider before the sheet may send anything else. */
export const unsureSessionStates: ReadonlySet<string> = new Set(['unsure', 'stop-asked'])

export interface SendLockInput {
  readonly plan: { readonly works: string } | null
  /** The key the plan was computed for, `null` when no plan is held. */
  readonly planKey: string | null
  /** The key of the fields as they are now. */
  readonly currentKey: string
  readonly verified: boolean
  readonly busy: string
  readonly session: { readonly state: string } | null
}

export interface SendLock {
  readonly disabled: boolean
  readonly label: string
}

/** Whether the Send button is disabled, and what it reads. Disabled is the attribute, not only a changed label. */
export const sendLock = (input: SendLockInput): SendLock => {
  if (input.session !== null && unsureSessionStates.has(input.session.state)) {
    return { disabled: true, label: 'Unsure: check on OpenAI' }
  }
  if (input.session !== null) return { disabled: true, label: 'Sent to OpenAI' }
  const planCurrent = input.plan !== null && input.planKey === input.currentKey
  const disabled = !planCurrent || !input.verified || input.busy !== ''
  return { disabled, label: 'Send to OpenAI' }
}
