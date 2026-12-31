import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { buildSchema, isObjectType, parse, validate } from 'graphql'
import { linearClosedStateTypes, linearCommentMutation, linearIssuesQuery, linearStatesQuery, linearUpdateMutation } from '../src/linear-tracker.ts'

/**
 * The Linear tracker's documents against Linear's own schema (`plans/17`, BL2). Every query and mutation is validated
 * with `graphql`'s `validate` against the vendored SDL, so a field Linear renamed, a mistyped variable or a wrong
 * argument fails here instead of on the first sync against a real workspace — and the `WorkflowState.type` values the
 * mapper reads as done are checked against the ones the schema documents.
 *
 * The SDL is a recorded fixture: `test/fixtures/README.md` holds its commit, checksum and the command that fetched it.
 */

const schemaFile = `${import.meta.dirname}/fixtures/linear-schema.graphql`

const documents = {
  issues: linearIssuesQuery,
  states: linearStatesQuery,
  comment: linearCommentMutation,
  update: linearUpdateMutation,
} as const

const schema = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const source = yield* fs.readFileString(schemaFile)

  return buildSchema(source)
})

/**
 * The `WorkflowState.type` values the schema documents, read from the field's description: the schema types the field as
 * `String!` and lists the values in prose, so this is the only machine-readable copy of the set Linear allows.
 */
const documentedStateTypes = (field: { readonly description: string | null | undefined }): ReadonlyArray<string> =>
  [...(field.description ?? '').matchAll(/"([a-z]+)"/g)].map(match => match[1] ?? '')

describe('the Linear tracker’s documents against Linear’s schema', () => {
  it.effect('every query and mutation validates, with no unknown field, argument or variable type', () =>
    Effect.gen(function* () {
      const built = yield* schema
      for (const [name, document] of Object.entries(documents)) {
        assert.deepStrictEqual(
          validate(built, parse(document)).map(issue => issue.message),
          [],
          `${name} does not validate`,
        )
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('the state types the mapper treats as done are the ones the schema documents', () =>
    Effect.gen(function* () {
      const built = yield* schema
      const state = built.getType('WorkflowState')
      assert.isTrue(isObjectType(state), 'the schema has no WorkflowState type')
      if (!isObjectType(state)) return
      const field = state.getFields()['type']
      assert.isDefined(field, 'WorkflowState has no type field')
      if (field === undefined) return
      const documented = documentedStateTypes(field)
      assert.isAtLeast(documented.length, 2, `WorkflowState.type documents no values: ${field.description ?? ''}`)
      for (const closed of linearClosedStateTypes)
        assert.include(documented, closed, `the mapper reads ${closed} as closed, and the schema does not document it`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
