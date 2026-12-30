import { Schema } from 'effect'

/**
 * The GitHub pull requests plugin's options: the `gh` executable both operations run (`vcs.pullRequest.refs` for the code
 * viewer, `vcs.pullRequest.list` for the Pull requests page). Off by default, with its own switch, and it needs no workstream.
 */
export const PullRequestsGithubOptions = Schema.Struct({
  command: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'The `gh` executable; default `gh` on PATH. A test points it at a fake script.' })),
  args: Schema.optionalKey(Schema.Array(Schema.String).annotate({ description: 'Arguments put before every `gh` call (a wrapper script, a profile flag).' })),
})
export type PullRequestsGithubOptions = typeof PullRequestsGithubOptions.Type
