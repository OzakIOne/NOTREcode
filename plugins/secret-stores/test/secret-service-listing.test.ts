import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Result } from 'effect'
import { secretServiceBackend } from '../src/secret-service.ts'

/**
 * What `names` reads out of a search. The real `secret-tool` prints an item's path, label, secret and schema on stdout and
 * every `attribute.<key> = <value>` line on stderr (libsecret `tool/secret-tool.c`, `on_retrieve_secret` calls
 * `g_printerr` for those), so a listing that reads one stream alone reports a keyring as empty while it holds items. Each
 * case is a `secret-tool` the test writes, and the backend is pointed at it by path, so no keyring is needed.
 */
const live = (name: string, script: ReadonlyArray<string>, check: (outcome: Result.Result<ReadonlyArray<string>, unknown>) => void) =>
  it.live(
    name,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-secret-tool-list-' })
        const binary = path.join(directory, 'secret-tool')
        yield* fs.writeFileString(binary, ['#!/bin/sh', ...script, ''].join('\n'))
        yield* fs.chmod(binary, 0o755)
        const backend = yield* secretServiceBackend({
          namespace: 'maocode-test',
          binary,
          environment: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
        })
        check(yield* Effect.result(backend.names))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

/** The item block `secret-tool search` writes on stdout: path, label, secret and schema, and no attributes. */
const itemOnStdout = `printf '%s\\n' '[1]' 'label = maocode NOTRECODE_TEST_ALIAS' 'secret = ' 'schema = org.freedesktop.Secret.Generic'`

const listed = (outcome: Result.Result<ReadonlyArray<string>, unknown>): ReadonlyArray<string> => {
  if (Result.isFailure(outcome)) return assert.fail(`the listing failed: ${String(outcome.failure)}`)
  return [...outcome.success]
}

describe('the Secret Service listing', () => {
  live(
    'reads the attributes secret-tool prints on stderr, next to the item block on stdout',
    [itemOnStdout, `printf '%s\\n' 'attribute.service = maocode-test' 'attribute.account = NOTRECODE_TEST_ALIAS' >&2`, 'exit 0'],
    outcome => assert.deepEqual(listed(outcome), ['NOTRECODE_TEST_ALIAS']),
  )

  live(
    'still reads an attribute line on stdout, so either stream names an item',
    [itemOnStdout, `printf '%s\\n' 'attribute.account = NOTRECODE_TEST_ALIAS'`, 'exit 0'],
    outcome => assert.deepEqual(listed(outcome), ['NOTRECODE_TEST_ALIAS']),
  )

  live('an empty keyring lists nothing, and is not a failure', ['exit 1'], outcome => assert.deepEqual(listed(outcome), []))

  live(
    'a search that cannot read the keyring fails instead of reporting no aliases',
    [`printf '%s\\n' 'secret-tool: The collection is locked' >&2`, 'exit 1'],
    outcome => assert.isTrue(Result.isFailure(outcome), 'a refused search must not read as an empty keyring'),
  )
})
