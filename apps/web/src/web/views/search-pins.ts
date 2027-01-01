import { SearchPin } from '@notrecode/runtime-contracts/search-pin'
import { Option, Schema } from 'effect'

export const SearchPinMove = Schema.Struct({ key: Schema.String, target: Schema.String, after: Schema.Boolean })
export type SearchPinMove = typeof SearchPinMove.Type

/** The results pinned to the top of Search (`web.searchPins`), in the user's order. */
export class SearchPins {
  /** Resolve both keys against the latest setting, including pins hidden from this page. */
  static readonly move = (pins: ReadonlyArray<SearchPin>, { key, target, after }: SearchPinMove): ReadonlyArray<SearchPin> => {
    const from = pins.findIndex(pin => pin.key === key)
    const onto = pins.findIndex(pin => pin.key === target)
    const pin = pins[from]
    if (pin === undefined || onto < 0 || from === onto) return pins
    const to = onto + Number(after) - Number(from < onto)
    if (from === to) return pins
    return pins.toSpliced(from, 1).toSpliced(to, 0, pin)
  }

  /** The pins of a stored setting: an entry that does not decode, or repeats one, is left out. */
  // oxlint-disable-next-line antislop/no-unknown-parameters -- the decoder entry: the config value arrives unparsed (`Schema.Json | undefined`) and each entry is decoded before use.
  static readonly of = (value: unknown): ReadonlyArray<SearchPin> => {
    const pins = new Map<string, SearchPin>()
    for (const entry of Array.isArray(value) ? value : []) {
      const pin = Option.getOrUndefined(Schema.decodeUnknownOption(SearchPin)(entry))
      if (pin !== undefined && !pins.has(pin.key)) pins.set(pin.key, pin)
    }
    return [...pins.values()]
  }

  static readonly has = (pins: ReadonlyArray<SearchPin> | undefined, key: string) => pins?.some(pin => pin.key === key) === true

  /** The pins with one added at the end, or taken out. */
  static readonly with = (pins: ReadonlyArray<SearchPin>, pin: SearchPin, pinned: boolean): ReadonlyArray<SearchPin> => {
    if (!pinned) return pins.filter(other => other.key !== pin.key)
    return SearchPins.has(pins, pin.key) ? pins : [...pins, pin]
  }
}
