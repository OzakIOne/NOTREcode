import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { migrate, type Migration } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

const Issue = Schema.Struct({ id: Schema.Number, title: Schema.String })
const Issues = Schema.Struct({ issues: Schema.Array(Issue) })
class IssuesUnavailable extends Schema.TaggedError<IssuesUnavailable>()('IssuesUnavailable', { message: Schema.String }) {}

const issuesList = defineOperation({
  id: 'issues.list',
  kind: 'query',
  description: 'Every issue, newest first. Read-only.',
  input: Schema.Struct({}),
  output: Issues,
  error: IssuesUnavailable,
})
const issuesAdd = defineOperation({
  id: 'issues.add',
  kind: 'mutation',
  description: 'Adds one issue. Runs only when the user asked.',
  input: Schema.Struct({ title: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(200)) }),
  output: Issues,
  error: IssuesUnavailable,
})

const statement = (id: string, run: (sql: SqlClient.SqlClient) => Migration['run']): Migration => ({
  id,
  run: Effect.flatMap(Effect.service(SqlClient.SqlClient), run),
})
const first = statement('001-issues', sql => Effect.asVoid(sql`CREATE TABLE issues (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`))
/** On purpose a step the first version cannot live with. */
const second = statement('002-subject', sql => Effect.asVoid(sql`ALTER TABLE issues RENAME COLUMN title TO subject`))

export const issuesVersions = {
  first: { migrations: [first], column: 'title' },
  second: { migrations: [first, second], column: 'subject' },
} as const

/** The smallest app: one table, one query, one mutation, one page. An ordinary plugin with nothing about Workers in it. */
export const issuesPlugin = (version: (typeof issuesVersions)[keyof typeof issuesVersions]) =>
  definePlugin({
    id: 'issues',
    version: String(version.migrations.length),
    operations: [issuesList, issuesAdd],
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'issues', migrations: version.migrations })
      const unavailable = (cause: { readonly message: string }) => new IssuesUnavailable({ message: cause.message })
      const list = Effect.map(sql<typeof Issue.Type>`SELECT id, ${sql(version.column)} AS title FROM issues ORDER BY id DESC`, issues => ({ issues }))

      return [
        contribute(issuesList).impl({ name: 'sqlite', run: () => Effect.mapError(list, unavailable) }),
        contribute(issuesAdd).impl({
          name: 'sqlite',
          run: input => Effect.mapError(Effect.andThen(sql`INSERT INTO issues (${sql(version.column)}) VALUES (${input.title})`, list), unavailable),
        }),
      ]
    }),
  })

export const issuesPage = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Issues</title>
<style>body{font:16px/1.5 system-ui;max-width:32rem;margin:2rem auto;padding:0 1rem}input,button{font:inherit;min-height:44px}</style>
<h1>Issues</h1><form><label>Title <input name="title" required maxlength="200"></label> <button>Add</button></form><ul></ul><p role="status"></p>
<script type="module">
const token = location.hash.slice(1), list = document.querySelector('ul'), status = document.querySelector('[role=status]')
const call = async (id, input) => {
  const answer = await fetch('invoke/' + id, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(input) })
  if (!answer.ok) return void (status.textContent = 'Not saved. Reload the page and try again.')
  const { issues } = await answer.json()
  list.replaceChildren(...issues.map(issue => Object.assign(document.createElement('li'), { textContent: issue.title })))
}
document.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault()
  await call('issues.add', { title: event.target.title.value })
  event.target.reset()
})
await call('issues.list', {})
</script></html>`
