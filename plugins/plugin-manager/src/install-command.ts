import { shellWord } from '@notrecode/runtime-contracts/notre-command'

/**
 * The line a person pastes to install one plugin: `notre plugins add <source>`, the folder it lives in, the hash its
 * registry published and the permissions an answer named. Every word is quoted
 * (`shellWord`).
 */
export const installCommand = (options: {
  readonly source: string
  /** The subdirectory of `source` that holds the plugin (a monorepo layout); `null` or empty for the source's root. */
  readonly path?: string | null | undefined
  /** The `sha256-…` hash a registry published for this release. */
  readonly integrity?: string | null | undefined
  /** The permissions to accept, one `--grant` each. */
  readonly grants?: ReadonlyArray<string> | undefined
}) => {
  const folder = options.path === null || options.path === undefined || options.path === '' ? [] : ['--path', shellWord(options.path)]
  const integrity = options.integrity === null || options.integrity === undefined ? [] : ['--expected-integrity', shellWord(options.integrity)]
  const grants = (options.grants ?? []).flatMap(grant => ['--grant', shellWord(grant)])

  return ['notre', 'plugins', 'add', shellWord(options.source), ...folder, ...integrity, ...grants].join(' ')
}
