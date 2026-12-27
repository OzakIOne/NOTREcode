import { Schema } from 'effect'

/**
 * One result pinned to the top of Search (`web.searchPins`). The key names the row; the rest is how it looked and what
 * it ran when it was pinned, for a row the page has not read yet (a thread that is no longer among the recent ones).
 */
export const SearchPin = Schema.Struct({
  key: Schema.String.check(Schema.isNonEmpty()).annotate({
    description:
      'The result: `action:<command>` for a command (`action:backlog.compose`), `tool:<operation>` for an operation, `scope:<scope>:<id>` for a thread or another object.',
  }),
  label: Schema.String.annotate({ description: 'The name it was pinned under.' }),
  command: Schema.Struct({ id: Schema.String, input: Schema.Json }).annotate({ description: 'The page command it runs, with its input.' }),
  kind: Schema.optionalKey(Schema.String),
  icon: Schema.optionalKey(Schema.String),
  tone: Schema.optionalKey(Schema.String),
  /** The object a thread's or an item's result stands for, so its own actions open from the pinned row too. */
  object: Schema.optionalKey(Schema.Struct({ kind: Schema.String, id: Schema.String, label: Schema.String })),
})
export type SearchPin = typeof SearchPin.Type
