/** What a visual review refused as a whole answers with, and how every surface reads it: "Refused: <the person's words>". */
export class Refusal {
  static readonly word = 'Refused'

  /** The answer in one phrase; undefined for any answer that is not a refusal with words. */
  static readonly said = (answer: { readonly selected: ReadonlyArray<string>; readonly custom: string | null }): string | undefined =>
    answer.selected.length === 1 && answer.selected[0] === Refusal.word && answer.custom !== null ? `${Refusal.word}: ${answer.custom}` : undefined
}
