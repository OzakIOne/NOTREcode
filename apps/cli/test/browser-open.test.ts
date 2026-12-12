import { assert, describe, it } from '@effect/vitest'
import { browserOpen } from '../src/browser-open.ts'

/**
 * Opening a URL in the person's browser (`mao serve --open`, `mao setup --web`): the platform opener, `BROWSER` when it
 * names one, and one rule for when it happens at all. The command is chosen here so a test never starts a browser; the
 * bundle proof drives the real opener through `BROWSER`.
 */
describe('browser opener', () => {
  it('opens with the platform opener, BROWSER when it names one, and nothing for none', () => {
    assert.deepStrictEqual(browserOpen.command({ url: 'http://127.0.0.1:7340', platform: 'darwin', browser: undefined }), {
      command: '/usr/bin/open',
      args: ['http://127.0.0.1:7340'],
    })
    assert.deepStrictEqual(browserOpen.command({ url: 'http://box:7340', platform: 'linux', browser: undefined }), {
      command: '/usr/bin/xdg-open',
      args: ['http://box:7340'],
    })
    assert.deepStrictEqual(browserOpen.command({ url: 'http://box:7340', platform: 'win32', browser: undefined }), {
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/c', 'start', '', 'http://box:7340'],
    })
    assert.deepStrictEqual(browserOpen.command({ url: 'http://box:7340', platform: 'linux', browser: 'firefox' }), {
      command: 'firefox',
      args: ['http://box:7340'],
    })
    assert.isUndefined(browserOpen.command({ url: 'http://box:7340', platform: 'darwin', browser: 'none' }), 'none opens no tab')
  })

  it('opens from a terminal, and for a flag the person typed even from a script, unless NOTRECODE_OPEN says no', () => {
    assert.isTrue(browserOpen.wanted({ asked: false, setting: undefined, terminal: true, ci: false }), 'a terminal opens the page')
    assert.isFalse(browserOpen.wanted({ asked: false, setting: undefined, terminal: false, ci: false }), 'a script opens nothing by itself')
    assert.isFalse(browserOpen.wanted({ asked: false, setting: undefined, terminal: true, ci: true }), 'CI opens nothing by itself')
    assert.isTrue(browserOpen.wanted({ asked: true, setting: undefined, terminal: false, ci: true }), '--open is the request itself')
    assert.isTrue(browserOpen.wanted({ asked: true, setting: '1', terminal: false, ci: true }))
    assert.isFalse(browserOpen.wanted({ asked: true, setting: '0', terminal: true, ci: false }), 'NOTRECODE_OPEN=0 still wins')
    assert.isFalse(browserOpen.wanted({ asked: true, setting: 'false', terminal: true, ci: false }))
  })
})
