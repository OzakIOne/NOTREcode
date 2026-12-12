import { Host } from '@maocode/host'
import { Effect, FileSystem, Path } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plans/17-verification-debt.md` AS1: the release workflow publishes four binaries, and only the runner's own asset
 * (`mao-linux-x64`) was ever executed: the checksums prove the bytes, they never prove that an arm64 Linux or an x64
 * macOS binary starts. Bun cross-compiles every target on one host (it downloads the target's runtime), so this check
 * builds the two assets a Mac can execute — `linux-arm64` under `qemu-aarch64`, `darwin-x64` under Rosetta (`arch
 * -x86_64`) — and reads each one's `mao --version`, the same smoke the workflow runs on the one asset it can run.
 *
 * The version it must print is the one the binary embeds (`apps/cli/src/version.ts`), so a stale or mislabelled asset is
 * caught here and not by a user who downloaded it.
 */

/** A binary's own answer to `--version` and the version that answer has to name. */
export interface BinaryVersion {
  /** The asset's name, as `dist/` and the release name it. */
  readonly binary: string
  /** The version `apps/cli/src/version.ts` exports: the only one this build may print. */
  readonly expected: string
  /** What the binary wrote to stdout. */
  readonly printed: string
}

/** One asset's verdict and the one line a report quotes. */
export interface BinaryVerdict {
  readonly ok: boolean
  readonly line: string
}

/**
 * The two parsers and the comparator the check and its test share, so a recorded output decides a verdict without
 * building or running a binary: the version the source declares, the version a label names, and whether they agree.
 */
export class ReleaseBinaries {
  /** The version the bundle embeds: `apps/cli/src/version.ts`'s `export const version = '0.0.2'`. */
  static versionOf(source: string): string | undefined {
    return /export const version = '([^']+)'/u.exec(source)?.[1]
  }

  /** The version a `--version` answer names, bare (`mao 0.0.2`) or stamped (`mao 0.0.2 (source 2721c4a4f1b9)`). */
  static printedVersion(printed: string): string | undefined {
    return /^mao (\S+)/u.exec(printed.trim())?.[1]
  }

  /** Whether this asset starts and prints the version it was built with; `line` names both when it does not. */
  static judge(input: BinaryVersion): BinaryVerdict {
    const printed = input.printed.trim()
    const first = printed.split('\n')[0] ?? ''
    if (printed === '') return { ok: false, line: `${input.binary} did not start: it printed nothing` }
    const version = ReleaseBinaries.printedVersion(printed)
    return version === input.expected
      ? { ok: true, line: `${input.binary} printed "${first}"` }
      : { ok: false, line: `${input.binary} printed "${first}", not the package version ${input.expected}` }
  }
}

/** The two assets a Mac can execute, with the launcher each needs: user-mode emulation for Linux, Rosetta for x64. */
const foreignTargets = [
  { target: 'linux-arm64', launcher: 'qemu-aarch64' },
  { target: 'darwin-x64', launcher: 'arch -x86_64' },
] as const

export const foreignBinaries: Check = {
  id: 'release/foreign-binaries',
  title: 'the foreign release binaries start on this machine and print the version they were built with (linux-arm64 under qemu, darwin-x64 under Rosetta)',
  cost: 'machine',
  ledger: 'AS1',
  slow: true,
  requires: {
    // `arch -x86_64` is macOS's Rosetta launcher, and the qemu below is a user-mode emulator: this half runs on a Mac.
    platforms: ['darwin'],
    binaries: ['bun', 'qemu-aarch64', 'arch'],
    note: 'Bun downloads each target runtime (~80 MiB per new target) so the build needs the network; qemu-aarch64 must be a linux/arm64 user-mode emulator (`nix run nixpkgs#qemu-utils` is not enough), and Rosetta must be installed for the x64 asset',
  },
  run: context =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      const home = yield* Commands.tempDirectory('maocode-foreign-home-')
      const out = path.join(yield* Commands.tempDirectory('maocode-foreign-dist-'), 'dist')
      const expected = ReleaseBinaries.versionOf(
        yield* Commands.asCheck(fs.readFileString(path.join(context.repoRoot, 'apps', 'cli', 'src', 'version.ts')), 'could not read apps/cli/src/version.ts'),
      )
      if (expected === undefined)
        return yield* new CheckFailure({
          message: 'apps/cli/src/version.ts exports no `version`',
          hint: 'The check reads the version the bundle embeds from that file; give it back its `export const version`.',
        })

      // One build produces both assets and `SHA256SUMS`, exactly as the release workflow builds all four on one Linux job.
      const built = yield* Commands.run({
        command: (yield* Host).execPath,
        args: ['apps/cli/build.ts', '--targets', foreignTargets.map(entry => entry.target).join(','), '--out-dir', out],
        cwd: context.repoRoot,
        timeoutMs: 900_000,
      })
      yield* Checks.requireThat(built.exitCode === 0, `apps/cli/build.ts exited ${built.exitCode}`, Checks.tail(built.stdout, built.stderr, 20))

      const verdicts: Array<BinaryVerdict> = []
      for (const entry of foreignTargets) {
        const binary = path.join(out, `mao-${entry.target}`)
        const launcher = entry.launcher.split(' ')
        const ran = yield* Commands.run({
          command: launcher[0] ?? entry.launcher,
          args: [...launcher.slice(1), binary, '--version'],
          cwd: out,
          // A scratch home: `--version` must answer without reading or writing the installation beside this checkout.
          env: { NOTRECODE_HOME: home },
          timeoutMs: 120_000,
        })
        yield* Checks.requireThat(ran.exitCode === 0, `${entry.launcher} ${binary} --version exited ${ran.exitCode}`, Checks.tail(ran.stdout, ran.stderr))
        const verdict = ReleaseBinaries.judge({ binary: `mao-${entry.target}`, expected, printed: ran.stdout })
        yield* Checks.requireThat(verdict.ok, verdict.line, Checks.tail(ran.stdout, ran.stderr))
        verdicts.push(verdict)
      }
      return Checks.passed(`${verdicts.length} foreign assets started and printed ${expected}`, verdicts.map(verdict => verdict.line).join('\n'))
    }),
}
