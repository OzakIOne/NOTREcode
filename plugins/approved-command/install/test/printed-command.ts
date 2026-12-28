import { installCommand } from '../../src/install-command.ts'

declare const process: {
  readonly argv: ReadonlyArray<string>
  readonly stdout: { write(text: string): void }
  readonly stderr: { write(text: string): void }
  exit(code: number): never
}

/**
 * Prints the exact install command the plugin gives a person, for the container proof. It calls the plugin's own
 * `installCommand`, so the proof never rebuilds the text by hand. Arguments: the folder, machine, user, uid, services
 * joined by commas, then one `name=sum` for each file in copy order.
 */
const words = process.argv.slice(2)
const folder = words[0]
const machine = words[1]
const user = words[2]
const uid = words[3]
const servicesText = words[4]
if (folder === undefined || machine === undefined || user === undefined || uid === undefined || servicesText === undefined) {
  process.stderr.write('usage: node printed-command.ts <folder> <machine> <user> <uid> <services> <name=sum>...\n')
  process.exit(2)
}

const files: Array<string> = []
const sums: Array<{ readonly name: string; readonly sum: string }> = []
for (const entry of words.slice(5)) {
  const equals = entry.indexOf('=')
  if (equals <= 0) {
    process.stderr.write(`printed-command.ts: not a name=sum entry: ${entry}\n`)
    process.exit(2)
  }
  const name = entry.slice(0, equals)
  files.push(name)
  sums.push({ name, sum: entry.slice(equals + 1) })
}
if (files.length === 0) {
  process.stderr.write('printed-command.ts: no file sums were given\n')
  process.exit(2)
}

process.stdout.write(`${installCommand({ machine, user, uid, services: servicesText.split(','), folder, files, sums })}\n`)
