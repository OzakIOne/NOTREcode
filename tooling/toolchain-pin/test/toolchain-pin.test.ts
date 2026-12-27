import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { Toolchain, type ToolRequirement } from '../../../plugins/toolchain/src/toolchain.ts'
import { flakeDrift, pinDrift } from '../check.ts'

/**
 * `.github/workflows/ci.yml` installs jj by hand from a release tarball, while `Toolchain.requirements` holds the jj
 * floor this build's workspace tests need (`plugins/toolchain/src/toolchain.ts`). Two numbers for one tool drift in both
 * directions: CI can install a release below the floor, and the floor can name a release the workflow has no way to
 * install. These hold the workflow CI runs, unchanged, to the floor the build reads, and pin each direction with the
 * one-line fixture that shows it.
 */
const root = new URL('../../../', import.meta.url).pathname

/**
 * The `Install jj` step of `ci.yml` with the release it pins: a case states the one line it changes (`pinned`), and
 * optionally the release its tarball URL names when that is not the pin.
 */
const jjStep = (input: { readonly pinned: string; readonly urlVersion?: string | undefined }): string => {
  const url = input.urlVersion ?? '${JJ_VERSION}'
  return [
    'jobs:',
    '  unit:',
    '    steps:',
    '      - name: Install jj',
    '        env:',
    `          JJ_VERSION: ${input.pinned}`,
    '        run: |',
    `          curl -fsSL -o "jj.tar.gz" "https://github.com/jj-vcs/jj/releases/download/v${url}/jj-v${url}-x86_64-unknown-linux-musl.tar.gz"`,
    '',
  ].join('\n')
}

/**
 * The same `Install jj` step, repeated once per job: `ci.yml` runs four jobs and each declares its own `JJ_VERSION`, so
 * the release CI installs is whichever job's step runs.
 */
const jjJobs = (pins: ReadonlyArray<string>): string =>
  [
    'jobs:',
    ...pins.flatMap((pinned, index) => [
      `  ${index === 0 ? 'unit' : `job-${index + 1}`}:`,
      '    steps:',
      '      - name: Install jj',
      '        env:',
      `          JJ_VERSION: ${pinned}`,
      '        run: |',
      `          curl -fsSL -o "jj.tar.gz" "https://github.com/jj-vcs/jj/releases/download/v\${JJ_VERSION}/jj-v\${JJ_VERSION}-x86_64-unknown-linux-musl.tar.gz"`,
    ]),
    '',
  ].join('\n')

/** One manifest row, so a case varies the floor without restating the other tools. */
const jjFloor = (minimum: string): ToolRequirement => ({
  tool: 'jj',
  minimum,
  required: false,
  why: 'a fixture reason',
  upgrade: 'a fixture upgrade',
})

describe('toolchain-pin', () => {
  it('passes when the pinned release is the floor', () => {
    assert.deepStrictEqual(pinDrift({ workflow: jjStep({ pinned: '0.46.0' }), requirements: [jjFloor('0.46.0')] }), [])
  })

  it('passes above the floor, so CI may move first', () => {
    assert.deepStrictEqual(pinDrift({ workflow: jjStep({ pinned: '0.47.1' }), requirements: [jjFloor('0.46.0')] }), [])
  })

  it('fails when CI pins a release below the floor, and names both numbers', () => {
    const drift = pinDrift({ workflow: jjStep({ pinned: '0.40.0' }), requirements: [jjFloor('0.46.0')] })
    assert.lengthOf(drift, 1)
    assert.include(drift[0]?.problem, '0.40.0')
    assert.include(drift[0]?.problem, '0.46.0')
    assert.include(drift[0]?.fix, '.github/workflows/ci.yml')
  })

  it('fails when the workflow pins nothing, because the guard has nothing to hold', () => {
    const drift = pinDrift({ workflow: jjStep({ pinned: '0.46.0' }).replace('          JJ_VERSION: 0.46.0\n', ''), requirements: [jjFloor('0.46.0')] })
    assert.lengthOf(drift, 1)
    assert.include(drift[0]?.problem, 'JJ_VERSION')
  })

  it('fails when the tarball names a release the pin does not, so the floor is not what CI installs', () => {
    const drift = pinDrift({ workflow: jjStep({ pinned: '0.46.0', urlVersion: '0.42.0' }), requirements: [jjFloor('0.46.0')] })
    assert.lengthOf(drift, 1)
    assert.include(drift[0]?.problem, '0.42.0')
  })

  it('fails when a pin is not an exact release a tarball URL can name', () => {
    const drift = pinDrift({ workflow: jjStep({ pinned: 'latest' }), requirements: [jjFloor('0.46.0')] })
    assert.lengthOf(drift, 1)
    assert.include(drift[0]?.problem, 'latest')
  })

  it('passes when every job pins the release the floor names', () => {
    assert.deepStrictEqual(pinDrift({ workflow: jjJobs(['0.46.0', '0.46.0']), requirements: [jjFloor('0.46.0')] }), [])
  })

  it('fails when the jobs pin different releases, naming every value and every `Install jj` step', () => {
    const drift = pinDrift({ workflow: jjJobs(['0.46.0', '0.40.0']), requirements: [jjFloor('0.46.0')] })
    assert.lengthOf(drift, 2)
    assert.include(drift[0]?.problem, '0.46.0')
    assert.include(drift[0]?.problem, '0.40.0')
    assert.include(drift[0]?.fix, 'Install jj')
    assert.include(drift[1]?.problem, '0.40.0')
    assert.include(drift[1]?.problem, '0.46.0')
  })

  it('checks each distinct pin against the floor, in first-seen order', () => {
    const drift = pinDrift({ workflow: jjJobs(['0.40.0', '0.42.0']), requirements: [jjFloor('0.46.0')] })
    assert.lengthOf(drift, 3)
    assert.include(drift[0]?.problem, '0.40.0')
    assert.include(drift[0]?.problem, '0.42.0')
    assert.include(drift[1]?.problem, '0.40.0')
    assert.include(drift[2]?.problem, '0.42.0')
  })

  it('fails when one job pins something that is not an exact release, even beside a good pin', () => {
    const drift = pinDrift({ workflow: jjJobs(['0.46.0', 'latest']), requirements: [jjFloor('0.46.0')] })
    assert.lengthOf(drift, 2)
    assert.include(drift[0]?.problem, '0.46.0')
    assert.include(drift[0]?.problem, 'latest')
    assert.include(drift[1]?.problem, 'latest')
    assert.include(drift[1]?.problem, 'not a release tag')
  })

  it('fails when the floor is not an exact release, which no tarball URL can name', () => {
    const drift = pinDrift({ workflow: jjStep({ pinned: '0.46.0' }), requirements: [jjFloor('0.46')] })
    assert.lengthOf(drift, 1)
    assert.include(drift[0]?.problem, '0.46')
  })

  it('fails when the manifest lists no jj row at all', () => {
    const drift = pinDrift({ workflow: jjStep({ pinned: '0.46.0' }), requirements: [] })
    assert.lengthOf(drift, 1)
    assert.include(drift[0]?.fix, 'plugins/toolchain/src/toolchain.ts')
  })

  it.effect('holds the workflow CI runs to the jj floor this build reads', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const workflow = yield* fs.readFileString(`${root}.github/workflows/ci.yml`)
      assert.deepStrictEqual(pinDrift({ workflow, requirements: Toolchain.requirements }), [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

describe('the Nix shell', () => {
  const pins = { nodeVersion: '24.22.3\n', packageManager: 'pnpm@12.23.0', requirements: [jjFloor('0.46.0')] }
  const flake = (versions: { readonly node?: string; readonly pnpm?: string; readonly jj?: string }) =>
    `      nodeVersion = "${versions.node ?? '24.22.3'}";\n      pnpmVersion = "${versions.pnpm ?? '12.23.0'}";\n      jjVersion = "${versions.jj ?? '0.48.0'}";\n`

  it('passes with the pinned Node and pnpm and a jj above the floor', () => {
    assert.deepStrictEqual(flakeDrift({ ...pins, flake: flake({}) }), [])
  })

  it('names both versions when one tool is behind', () => {
    const cases = [
      { versions: { node: '24.20.0' }, given: '24.20.0', wanted: '24.22.3' },
      { versions: { pnpm: '12.9.0' }, given: '12.9.0', wanted: '12.23.0' },
      { versions: { jj: '0.40.0' }, given: '0.40.0', wanted: '0.46.0' },
    ]
    for (const { versions, given, wanted } of cases) {
      const drift = flakeDrift({ ...pins, flake: flake(versions) })
      assert.lengthOf(drift, 1)
      assert.include(drift[0]?.problem, given)
      assert.include(drift[0]?.problem, wanted)
      assert.include(drift[0]?.fix, 'tooling/nix/flake.nix')
    }
  })

  it('fails for each version it cannot find', () => {
    assert.lengthOf(flakeDrift({ ...pins, flake: '{ }' }), 3)
  })
})
