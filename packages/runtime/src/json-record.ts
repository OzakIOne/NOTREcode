import type { JsonObject } from '@notrecode/runtime-contracts/services'
import { Option, Schema } from 'effect'

const JsonRecord = Schema.Record(Schema.String, Schema.Json)

/** A stored JSON value read as an object, or `undefined` when it is absent or not an object. */
export const recordAt = (value: Schema.Json | undefined): JsonObject | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(JsonRecord)(value))
