import { Effect, Layer, Schema } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'

const GraphqlRequest = Schema.Struct({ query: Schema.String, variables: Schema.Record(Schema.String, Schema.NullOr(Schema.String)) })
const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(GraphqlRequest))

interface FakeLinearIssue {
  readonly identifier: string
  readonly title: string
  readonly labels?: ReadonlyArray<string>
  readonly comments?: ReadonlyArray<{ readonly id: string; readonly body: string; readonly user: string }>
  /** Identifiers of the issues that block this one, answered as `inverseRelations` of type `blocks`. */
  readonly blockedBy?: ReadonlyArray<string>
}

const defaultIssues: ReadonlyArray<FakeLinearIssue> = [
  {
    identifier: 'ENG-7',
    title: 'Speed up search',
    labels: ['perf'],
    comments: [{ id: 'c1', body: 'p95 is 2 s', user: 'Ana' }],
  },
]

/**
 * An in-process Linear GraphQL endpoint: answers the four documents the tracker sends and records what it received.
 * `issues` sets what the team holds (default: one `ENG-7` labeled `perf`); every issue starts in a started state, and
 * the first update mutation moves them all to completed, like a team with one workflow. `update: 'rejected'` is the
 * team that refuses the move: the mutation answers `success: false` and no state changes. An issue's `blockedBy` is
 * answered as the `inverseRelations` a `blocks` relation leaves on it, which is how Linear reports a blocker. Issues come
 * `pageSize` at a time (default 25) and the cursor is the place the next page starts at. `team.issues` can be replaced
 * between two syncs, as the team changes it.
 */
export const fakeLinear = (
  options: { readonly issues?: ReadonlyArray<FakeLinearIssue>; readonly update?: 'accepted' | 'rejected'; readonly pageSize?: number } = {},
) => {
  const team = { issues: options.issues ?? defaultIssues }
  const pageSize = options.pageSize ?? 25
  const rejects = options.update === 'rejected'
  const received: Array<{ readonly authorization: string | undefined; readonly query: string; readonly variables: Readonly<Record<string, string | null>> }> =
    []
  const state = { value: 'started' }
  const client = HttpClient.make(request =>
    Effect.sync(() => {
      const body = request.body._tag === 'Uint8Array' ? new TextDecoder().decode(request.body.body) : '{}'
      const parsed = decodeRequest(body)
      received.push({ authorization: request.headers['authorization'], query: parsed.query, variables: parsed.variables })
      const answer = (data: typeof Schema.Json.Type) =>
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } }))
      if (parsed.query.startsWith('query Issues')) {
        const start = Number(parsed.variables['after'] ?? 0)
        const end = start + pageSize
        return answer({
          issues: {
            pageInfo: { hasNextPage: end < team.issues.length, endCursor: String(end) },
            nodes: team.issues.slice(start, end).map(issue => ({
              identifier: issue.identifier,
              url: `https://linear.app/acme/issue/${issue.identifier}`,
              title: issue.title,
              description: null,
              updatedAt: '2026-01-01T00:00:00Z',
              state: { type: state.value },
              labels: { nodes: (issue.labels ?? []).map(name => ({ name })) },
              comments: {
                nodes: (issue.comments ?? []).map(comment => ({
                  id: comment.id,
                  body: comment.body,
                  createdAt: '2026-01-01T00:00:00Z',
                  user: { name: comment.user },
                })),
              },
              inverseRelations: {
                nodes: (issue.blockedBy ?? []).map(identifier => ({ type: 'blocks', issue: { identifier } })),
              },
            })),
          },
        })
      }
      if (parsed.query.startsWith('query States'))
        return answer({
          issue: {
            id: 'uuid-7',
            team: {
              states: {
                nodes: [
                  { id: 's-started', type: 'started' },
                  { id: 's-done', type: 'completed' },
                ],
              },
            },
          },
        })
      if (parsed.query.startsWith('mutation Comment')) return answer({ commentCreate: { comment: { id: 'c2' } } })
      if (rejects) return answer({ issueUpdate: { success: false } })
      state.value = 'completed'
      return answer({ issueUpdate: { success: true } })
    }),
  )
  return { received, team, layer: Layer.succeed(HttpClient.HttpClient, client) }
}
