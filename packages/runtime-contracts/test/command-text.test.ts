import { assert, describe, it } from '@effect/vitest'
import { CommandText } from '../src/command-text.ts'

const planted = 'PLANTED0value'

describe('CommandText', () => {
  it('leaves a plain command as it is, on one line', () => {
    for (const command of [
      'pnpm dev',
      'tail -f server.log',
      'sort -u names.txt',
      'pnpm run auth:dev',
      'docker run keycloak:latest',
      'echo $$ > job.pid; echo > job.flag; exec sleep 60',
      'until test -e job.flag; do sleep 0.05; done',
    ])
      assert.strictEqual(CommandText.name(command), command)
    assert.strictEqual(CommandText.name('  pnpm\n   dev '), 'pnpm dev')
  })

  it('never shows an environment variable', () => {
    for (const [command, name] of [
      [`API=${planted} pnpm dev`, 'pnpm dev'],
      [`A="x ${planted}" B='${planted}' pnpm dev`, 'pnpm dev'],
      [`env stage=${planted} pnpm dev`, 'pnpm dev'],
      [`export stage=${planted}; pnpm dev`, 'pnpm dev'],
      [`cd app && PORT=${planted} pnpm dev`, 'cd app && pnpm dev'],
      [`stage=$(cat $(ls ${planted}) x) pnpm dev`, 'pnpm dev'],
      [`docker run -e stage=${planted} --env MODE=${planted} web`, 'docker run web'],
      [`A="${planted} never closed`, 'a command'],
      [`A=${planted}`, 'a command'],
    ] as const)
      assert.strictEqual(CommandText.name(command), name, command)
  })

  it('hides values that look like secrets', () => {
    for (const command of [
      `curl -H "Authorization: Basic ${planted}" https://x.dev`,
      `curl -H 'Cookie: a=1; sid=${planted}' https://x.dev`,
      `curl -H 'X-Api-Key: ${planted}' https://x.dev`,
      `curl -u "me:${planted}" https://x.dev`,
      `curl --user me:${planted} https://x.dev`,
      `curl https://me:${planted}@x.dev/path`,
      `curl 'https://x.dev/?access_token=${planted}'`,
      `curl -d '{"token":"${planted}"}' https://x.dev`,
      `curl -d "{\\"token\\":\\"${planted}\\"}" https://x.dev`,
      `deploy --auth-token ${planted}`,
      `deploy --password="a ${planted}"`,
      `mysql -u root -p${planted} shop`,
      `sshpass -p ${planted} ssh host`,
      `bash -c "TOKEN=${planted} deploy"`,
    ]) {
      assert.notInclude(CommandText.shown(command), 'PLANTED', command)
      assert.notInclude(CommandText.name(command), 'PLANTED', command)
    }
    assert.strictEqual(CommandText.name(`deploy --auth-token ${planted} --watch`), 'deploy --auth-token [REDACTED] --watch')
  })

  it('hides before it cuts, so no part of a secret is left at the end', () => {
    const name = CommandText.name(`${'x'.repeat(40)} --password ${planted}`)
    assert.lengthOf(name, 60)
    assert.isTrue(name.endsWith('…'))
    assert.notInclude(name, 'PLANT')
  })
})
