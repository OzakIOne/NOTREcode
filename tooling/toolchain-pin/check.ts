import { Toolchain, type ToolRequirement } from '../../plugins/toolchain/src/toolchain.ts'

/**
 * One tool, two numbers. `.github/workflows/ci.yml` installs jj from a release tarball by hand, because the runner has
 * no jj and its unit project drives the real binary; `Toolchain.requirements` holds the jj floor this build's workspace
 * tests need. Nothing read both, so they could drift in both directions: CI installs a release below the floor, or the
 * floor names a release the workflow has no way to install. This reads the two files a person would and says which one
 * disagrees, in the terms both of them carry.
 *
 * The workflow keeps its pin (moving it is the workflow owner's call); the guard only stops it from drifting away from
 * the floor unnoticed.
 */
interface Drift {
  /** What disagrees: the two values, named as each file writes them. */
  readonly problem: string
  /** The one edit that makes them agree again. */
  readonly fix: string
}

/** A release tag names `major.minor.patch`; `0.46`, `latest` and `v0.46.0` are not a tarball URL. */
const exactRelease = /^\d+\.\d+\.\d+$/u

/** The pinned release, however the step indents it. */
const pinPattern = /^[^\S\n]*JJ_VERSION:[^\S\n]*([^\s#]+)/gmu

/** A jj download URL naming its release literally, instead of deriving it from the pin. */
const literalDownload = /jj-vcs\/jj\/releases\/download\/v(\d+\.\d+\.\d+)\//gu

/** The tarball URL reads the pin, so the release the workflow names is the release it downloads. */
const derivedDownload = /jj-vcs\/jj\/releases\/download\/v\$\{JJ_VERSION\}\//u

/**
 * Every release the workflow pins, one entry per distinct value in the order the file first names it: `ci.yml` installs
 * jj in four jobs and each step declares its own `JJ_VERSION`, so reading one and stopping would hold the floor to
 * whichever job happens to come first.
 */
const pinnedJj = (workflow: string): ReadonlyArray<string> => Array.from(new Set(Array.from(workflow.matchAll(pinPattern), match => match[1] ?? '')))

const releasesNamedLiterally = (workflow: string): ReadonlyArray<string> => Array.from(workflow.matchAll(literalDownload), match => match[1] ?? '')

/**
 * What disagrees between the workflow CI runs and the jj row of `Toolchain.requirements`: empty when CI installs a
 * release at or above the floor, derived from the pin it states.
 */
export const pinDrift = (input: { readonly workflow: string; readonly requirements: ReadonlyArray<ToolRequirement> }): ReadonlyArray<Drift> => {
  const floor = input.requirements.find(row => row.tool === 'jj')
  if (floor === undefined) {
    return [
      {
        problem: 'Toolchain.requirements lists no jj row, so CI and the floor have nothing left to agree on',
        fix: 'Put the jj row back in `Toolchain.requirements` (plugins/toolchain/src/toolchain.ts): the workflow installs a tool the manifest no longer describes.',
      },
    ]
  }
  const drift: Array<Drift> = []
  if (!exactRelease.test(floor.minimum)) {
    drift.push({
      problem: `the jj floor ${floor.minimum} is not an exact release (major.minor.patch), and the workflow installs jj from a tarball URL built out of a release tag`,
      fix: `Name a released jj version as the floor in \`Toolchain.requirements\` (plugins/toolchain/src/toolchain.ts), not ${floor.minimum}.`,
    })
  }
  const pins = pinnedJj(input.workflow)
  if (pins.length === 0) {
    drift.push({
      problem: '`.github/workflows/ci.yml` no longer pins jj with `JJ_VERSION`, so nothing compares the release CI installs with the floor',
      fix: 'Keep the `Install jj` step pinning `JJ_VERSION: <release>` in `.github/workflows/ci.yml`; if jj no longer comes from a release tarball, teach `tooling/toolchain-pin/check.ts` the new way instead of deleting the pin.',
    })
    return drift
  }
  if (pins.length > 1) {
    drift.push({
      problem: `\`.github/workflows/ci.yml\` pins jj differently in different \`Install jj\` steps (${pins.join(', ')}), so the release CI installs is whichever job runs`,
      fix: `Pin the same \`JJ_VERSION\` in every \`Install jj\` step of .github/workflows/ci.yml (${pins.join(', ')} today): the floor is compared against one release, not one release per job.`,
    })
  }
  for (const pinned of pins) {
    if (!exactRelease.test(pinned)) {
      drift.push({
        problem: `\`.github/workflows/ci.yml\` pins JJ_VERSION ${pinned}, which is not a release tag the tarball URL can name`,
        fix: `Pin a released jj version (\`0.46.0\`, not \`0.46\` or \`latest\`) as \`JJ_VERSION\` in every \`Install jj\` step of .github/workflows/ci.yml.`,
      })
    }
  }
  /** The first pin written, which is what the tarball URL wording compares against. */
  const pinned = pins[0] ?? ''
  const literal = releasesNamedLiterally(input.workflow)
  if (literal.some(version => version !== pinned)) {
    drift.push({
      problem: `\`.github/workflows/ci.yml\` downloads jj v${literal.find(version => version !== pinned) ?? ''} while pinning JJ_VERSION ${pinned}, so the floor names a release CI does not install`,
      fix: 'Build the tarball URL out of the pin (`releases/download/v${JJ_VERSION}/…`), so the version CI declares is the version CI installs.',
    })
  } else if (!derivedDownload.test(input.workflow)) {
    drift.push({
      problem: `\`.github/workflows/ci.yml\` pins JJ_VERSION ${pinned} but downloads a jj release that does not read the pin`,
      fix: 'Read the pin in the download URL (`releases/download/v${JJ_VERSION}/jj-v${JJ_VERSION}-…`), so the two cannot disagree.',
    })
  }
  for (const pinned of pins) {
    if (exactRelease.test(pinned) && Toolchain.compareVersions(pinned, floor.minimum) < 0) {
      drift.push({
        problem: `CI installs jj ${pinned}, below the jj floor ${floor.minimum} in \`Toolchain.requirements\`, so the tests CI runs on a release this build does not support`,
        fix: `Raise \`JJ_VERSION\` in .github/workflows/ci.yml to ${floor.minimum} or newer; lowering the floor instead means editing plugins/toolchain/src/toolchain.ts and the workspace tests it names, not the pin.`,
      })
    }
  }
  return drift
}

/**
 * What disagrees between the Nix shell a contributor enters (`tooling/nix/flake.nix`) and the versions the repository
 * pins: Node and pnpm exactly, jj at or above the floor. The flake cannot read those files itself, because Nix would
 * then copy the whole repository into its store.
 */
export const flakeDrift = (input: {
  readonly flake: string
  readonly nodeVersion: string
  readonly packageManager: string
  readonly requirements: ReadonlyArray<ToolRequirement>
}): ReadonlyArray<Drift> => {
  const file = 'tooling/nix/flake.nix'
  const given = (name: string) => new RegExp(`^\\s*${name} = "([^"]+)";`, 'mu').exec(input.flake)?.[1] ?? 'nothing'
  const drift: Array<Drift> = []
  const node = input.nodeVersion.trim()
  if (given('nodeVersion') !== node) {
    drift.push({
      problem: `\`${file}\` gives Node ${given('nodeVersion')}, but .node-version asks for ${node}`,
      fix: `Set \`nodeVersion\` in ${file} to ${node} and move its nixpkgs revision to one that has it, then run \`nix flake lock path:tooling/nix\`.`,
    })
  }
  const pnpm = input.packageManager.replace(/^pnpm@/u, '').replace(/\+.*$/u, '')
  if (given('pnpmVersion') !== pnpm) {
    drift.push({
      problem: `\`${file}\` gives pnpm ${given('pnpmVersion')}, but \`packageManager\` in package.json asks for ${pnpm}`,
      fix: `Set \`pnpmVersion\` in ${file} to ${pnpm} and replace each platform's hash with \`npm view @pnpm/exe.<platform>@${pnpm} dist.integrity\`.`,
    })
  }
  const floor = input.requirements.find(row => row.tool === 'jj')
  const jj = given('jjVersion')
  if (floor !== undefined && (!exactRelease.test(jj) || Toolchain.compareVersions(jj, floor.minimum) < 0)) {
    drift.push({
      problem: `\`${file}\` gives jj ${jj}, below the jj floor ${floor.minimum} in \`Toolchain.requirements\``,
      fix: `Set \`jjVersion\` in ${file} to ${floor.minimum} or newer and move its nixpkgs revision to one that has it.`,
    })
  }
  return drift
}
