import { redactText } from './redaction.ts'

/** Longer than any command a list shows a part of; what follows cannot be seen, so it is not looked at. */
const readUpTo = 4_000
/** What a name takes at most, so several fit beside each other in a sentence. */
const nameLength = 60

/** One shell word, quoted parts, `$(…)` and backticks included; an unclosed quote runs to the end. */
const word =
  String.raw`(?:"(?:[^"\\]|\\[\s\S])*(?:"|$)|'[^']*(?:'|$)|\$\((?:[^()]|\([^()]*\))*(?:\)|$)|` + '`[^`]*(?:`|$)' + String.raw`|\\[\s\S]|[^\s;&|()<>"'\\` + '`])'
const secretName = String.raw`[\w.-]*(?:token|passw|passphrase|secret|key|auth|credential|cookie|bearer)[\w.-]*`
const hidden = '[REDACTED]'

/** `NAME=value` where a shell reads an assignment: before a command, after `env` or `export`. */
const assignments = new RegExp(
  String.raw`(?<=^\s*|[;&|({\n]\s*|\b(?:then|do|else)\s+)(?:(?:env|export)\s+)?(?:[A-Za-z_]\w*\+?=${word}*(?:\s+|$|(?=[;&|)}])))+`,
  'gu',
)
/** The same handed to a program (`docker run -e name=value`). */
const environmentFlags = new RegExp(String.raw`(?<=\s)(?:-e|--env)[\s=]+["']?[A-Za-z_]\w*=${word}*\s*`, 'gu')
/** An upper-case name is an environment variable wherever it stands. */
const environmentNames = new RegExp(String.raw`(?<=^|[\s;&|({"'])[A-Z_][A-Z0-9_]*\+?=${word}*\s*`, 'gu')
/** A header whose value holds spaces: hidden to the end of its quotes. */
const headers = /((?:authorization|cookie|x-[\w-]+)\s*:\s*)[^"'\n]+/giu
const userInAddress = /(\b[a-z][\w+.-]*:\/\/)[^\s/@"']+@/giu
/** `mysql -psecret` and `sshpass -p secret`. */
const attachedPasswords = new RegExp(String.raw`(\b(?:mysql|mariadb|sshpass)[\w-]*\b[^;|&\n]*?\s-p\s*)${word}+`, 'gu')
const userFlags = new RegExp(String.raw`((?<=\s)(?:-u\s*|--(?:proxy-)?user[\s=]+))(${word}+)`, 'gu')
const secretFlags = new RegExp(String.raw`((?<![\w.-])(?:-{1,2}${secretName}(?:=|\s+(?!-))|${secretName}=))${word}+`, 'giu')
/** `"token": "value"`, also with its quotes escaped, and `token: value`. */
const secretFields = new RegExp(String.raw`((?<![\w.-])${secretName}(?:\\?["']\s*:\s*|\s*:\s+))${word}+`, 'giu')

const shown = (command: string): string => {
  const plain = command
    .slice(0, readUpTo)
    .replace(assignments, '')
    .replace(environmentFlags, '')
    .replace(environmentNames, '')
    .replace(headers, `$1${hidden}`)
    .replace(userInAddress, `$1${hidden}@`)
    .replace(attachedPasswords, `$1${hidden}`)
    .replace(userFlags, (match, flag: string, value: string) => (value.includes(':') ? `${flag}${hidden}` : match))
    .replace(secretFlags, `$1${hidden}`)
    .replace(secretFields, `$1${hidden}`)

  return redactText(plain)
    .text.replace(/^[\s;&]+/u, '')
    .trim()
}

const name = (command: string): string => {
  const line = shown(command).replaceAll(/\s+/gu, ' ')
  if (line === '') return 'a command'
  return line.length <= nameLength ? line : `${line.slice(0, nameLength - 1)}…`
}

/**
 * A command line as a person may read it: without the environment variables it sets, and with values that look like
 * secrets hidden. `name` is that on one short line, for a list or a sentence. Both hide before they cut, so no part of a
 * value is left at the end.
 */
export const CommandText = { shown, name }
