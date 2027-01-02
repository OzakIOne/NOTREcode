import { assert, describe, it } from '@effect/vitest'
import { accountsAdd, accountsEnable, accountsList, accountsSignIn, accountsStatus } from '@notrecode/ai-accounts/contracts'
import { SchemaAST } from 'effect'
import { copiedCommands } from '../src/places.ts'

/**
 * Every command a cloud place's fix row can copy is a real `notre` command: its group and verb are the id of an accounts
 * operation, and every flag and positional it uses is an input field that operation declares. The CLI generates its
 * commands from these declarations, so a button that copies a renamed flag fails here, not on a person's machine.
 */
const copied = [
  ['list', copiedCommands.list, accountsList],
  ['add', copiedCommands.add('codex'), accountsAdd],
  ['add', copiedCommands.add('claude'), accountsAdd],
  ['enableVerify', copiedCommands.enableVerify('codex-demo'), accountsEnable],
  ['signIn', copiedCommands.signIn('codex-demo'), accountsSignIn],
  ['status', copiedCommands.status('codex-demo'), accountsStatus],
] as const

/** The input fields of an operation: the property names of its input's object schema. */
const fieldsOf = (ast: SchemaAST.AST): ReadonlyArray<string> =>
  ast instanceof SchemaAST.Objects ? ast.propertySignatures.map(signature => String(signature.name)) : []

/** The verb a generated command takes from its operation: `accounts.signIn` is `accounts sign-in`. */
const verbOf = (operation: string): string => (operation.split('.')[1] ?? '').replace(/[A-Z]/gu, letter => `-${letter.toLowerCase()}`)

describe('the commands a cloud fix row copies exist as accounts operations', () => {
  for (const [name, command, operation] of copied) {
    it(`${name}: \`${command}\` is the command of ${operation.id}, with its flags`, () => {
      const words = command.split(' ')
      assert.strictEqual(words[0], 'notre', `${name} starts with notre`)
      assert.strictEqual(words[1], 'accounts', `${name} is an accounts command`)
      assert.strictEqual(words[2], verbOf(operation.id), `${name} names the verb of ${operation.id}`)

      const fields = fieldsOf(operation.input.ast)
      assert.isAbove(fields.length, 0, `${operation.id} declares its input fields`)
      // A `--flag` must be an input field; the bare word after the verb is the account id, which is the `account` field.
      for (const word of words.slice(3)) {
        if (word.startsWith('--')) {
          assert.include(fields, word.slice(2), `${command}: ${word} is a field of ${operation.id}`)
        } else if (word !== 'codex' && word !== 'claude') {
          assert.include(fields, 'account', `${command}: the id is the account field of ${operation.id}`)
        }
      }
      // `--kind` takes the kind the operation's kind field allows.
      if (words.includes('--kind')) {
        assert.include(fields, 'kind', `${command}: --kind is a field of ${operation.id}`)
      }
    })
  }
})
