/** What a set-up step says where its command has no line of its own: what to do, then what to know about the command. */
export const stepWords = (step: { readonly hint: string; readonly note?: string | undefined }) =>
  step.note === undefined ? step.hint : `${step.hint} ${step.note}`
