import { treeRule } from '../rule.ts'

/** A use of the kernel's own person checks, past the line that imports them. */
const use = /\b(?:callerIsPerson|actsAsPerson)\b/gu

/**
 * How many times a source file checks by hand whether a person calls. Who may take a person's step is decided in one
 * place (`PersonGate`, packages/runtime-contracts/src/person-only.ts, which the kernel's definitions feed); a new check
 * elsewhere is a `personOnly` mark or a `PersonGate` call instead.
 */
export const personGuards = treeRule<number>({
  id: 'person-guards',
  reads: path =>
    /^(?:plugins|packages|apps)\/[^/]+\/src\/.*\.ts$/u.test(path) &&
    !path.endsWith('.test.ts') &&
    !path.startsWith('packages/kernel/') &&
    path !== 'packages/runtime-contracts/src/person-only.ts',
  scan: file => {
    const uses = file.text
      .split('\n')
      .filter(line => !/^\s*(?:import|export)\b.*\bfrom\b/u.test(line) && !/^\s*(?:\*|\/\/)/u.test(line))
      .reduce((total, line) => total + (line.match(use)?.length ?? 0), 0)

    return uses === 0 ? undefined : uses
  },
})
