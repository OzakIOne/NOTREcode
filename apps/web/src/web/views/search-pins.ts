import { SearchPin } from '@notrecode/runtime-contracts/search-pin'
import { Option, Schema } from 'effect'

/** The results pinned to the top of Search (`web.searchPins`), in the order they were pinned. */
export class SearchPins {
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
