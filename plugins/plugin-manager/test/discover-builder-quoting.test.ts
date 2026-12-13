import { describe, expect, it } from '@effect/vitest'
import { ProfileBuilder } from '../src/ui/discover/builder.ts'
import { catalog } from './fixtures/discover-catalog.ts'

/** The fixture catalog plus one ordinary text setting: the secret `goals.token` stays secret. */
const withAuthor = () => {
  const goals = catalog().plugins[0]!
  const author = {
    ...goals.settings[2]!,
    key: 'goals.author',
    path: ['plugins', 'builtin', 'goals', 'config', 'author'],
    secret: false,
  }
  return { ...catalog(), plugins: [{ ...goals, settings: [...goals.settings, author] }, catalog().plugins[1]!] }
}

const commands = (key: string, value: string | number) => ProfileBuilder.setCommands(withAuthor(), { switches: new Map(), values: new Map([[key, value]]) })

describe('the manual config line for a setting', () => {
  it('quotes an apostrophe in a text value as one shell word', () => {
    expect(commands('goals.author', "O'Brien")).toEqual([String.raw`notre config set goals.author '"O'\''Brien"'`])
  })

  it('leaves a value without an apostrophe exactly as it printed before', () => {
    expect(commands('goals.author', 'plain')).toEqual([String.raw`notre config set goals.author '"plain"'`])
    expect(commands('goals.author', 'héllo wörld\t')).toEqual([String.raw`notre config set goals.author '"héllo wörld\t"'`])
    expect(commands('goals.maxRounds', 5)).toEqual([String.raw`notre config set goals.maxRounds '5'`])
  })
})
