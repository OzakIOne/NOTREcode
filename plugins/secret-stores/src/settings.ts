import { Schema } from 'effect'

/** What `plugins.builtin.secret-stores.config` holds: a settings module, so the runtime's entry imports no plugin code. */
export const SecretStoresOptions = Schema.Struct({
  /** Backend ids in lookup order; ids it does not name follow by their own number (OS keyring 10, vaults 20, file 90). */
  order: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: 'Secret store ids in lookup order; stores it does not name follow by their own number (OS keyring 10, vaults 20, file 90).',
  }),
  /** Where `secrets.set` writes: a backend id, or `auto` (default) for the first ready writable one. */
  writeTo: Schema.optionalKey(Schema.String).annotate({
    description: 'Where `notre secrets set` stores a secret: a secret store id, or `auto` (default) for the first ready writable one.',
  }),
  /**
   * How long a value read from an OS keyring is reused in memory. 0 (default) reads the store every time; environment,
   * home secrets, vaults, misses and errors are never cached, and `secrets.set`/`secrets.remove` drop the cache at once.
   */
  cacheSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3600 }))).annotate({
    description:
      'How long a value read from an OS keyring (macOS keychain, Linux Secret Service) is reused in memory, in seconds. 0 (default) reads the store every time; environment, home secrets, vaults, misses and errors are never cached.',
  }),
})
export type SecretStoresOptions = typeof SecretStoresOptions.Type
