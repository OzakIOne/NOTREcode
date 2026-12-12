import { describe, expect, it } from '@effect/vitest'
import { WebSearchProviderVerdicts, webSearchProviderChecks } from '../src/checks/web-search-providers.ts'

const hit = (title: string, url: string) => ({ title, url })

describe('the web search provider verdict', () => {
  it('passes a provider that answered hits with absolute URLs and titles', () => {
    const verdict = WebSearchProviderVerdicts.judge({
      provider: 'duckduckgo',
      query: 'effect typescript library',
      hits: [hit('Effect | TypeScript for the AI Era', 'https://effect.website/')],
      scrapes: true,
    })
    expect(verdict.status).toBe('passed')
    expect(verdict.detail).toContain('1 normalized hits')
  })

  it('fails a hit that is not normalized, naming which part broke', () => {
    const relative = WebSearchProviderVerdicts.judge({
      provider: 'tavily',
      query: 'q',
      hits: [hit('Fine', 'https://fine.test/'), hit('Broken', '/relative')],
      scrapes: false,
    })
    expect(relative.status).toBe('failed')
    expect(relative.detail).toContain('not absolute')
    const untitled = WebSearchProviderVerdicts.judge({ provider: 'exa', query: 'q', hits: [hit('  ', 'https://fine.test/')], scrapes: false })
    expect(untitled.status).toBe('failed')
    expect(untitled.detail).toContain('empty title')
  })

  it('skips a scraped provider that answered nothing, naming the captcha it may be serving', () => {
    const verdict = WebSearchProviderVerdicts.judge({ provider: 'duckduckgo', query: 'q', hits: [], scrapes: true })
    expect(verdict.status).toBe('skipped')
    expect(verdict.detail).toContain('captcha')
    expect(verdict.detail).toContain('rate-limiting')
  })

  it('fails a JSON API that answered nothing: that is a regression, not a captcha', () => {
    const verdict = WebSearchProviderVerdicts.judge({ provider: 'tavily', query: 'q', hits: [], scrapes: false })
    expect(verdict.status).toBe('failed')
  })

  it('reads a captcha, a rate limit and a 429 as a refusal to skip on', () => {
    for (const message of [
      'duckduckgo answered HTTP 429',
      'tavily rate limit reached: retry later, or list another provider first.',
      'exa request failed: the page showed a captcha',
      'searxng answered HTTP 403: unusual traffic from this address',
    ])
      expect(WebSearchProviderVerdicts.refused(message)).toBe(true)
  })

  it('does not read a changed response shape as a refusal: that stays a red line', () => {
    for (const message of ['tavily returned an unexpected response', 'exa did not answer in time', 'brave answered HTTP 401'])
      expect(WebSearchProviderVerdicts.refused(message)).toBe(false)
  })
})

describe('the web search provider checks', () => {
  it('offers one check per provider, all closing WT3, the keyless one first', () => {
    expect(webSearchProviderChecks.map(check => check.id)).toEqual([
      'web-tools/duckduckgo-search',
      'web-tools/searxng-search',
      'web-tools/tavily-search',
      'web-tools/exa-search',
    ])
    for (const check of webSearchProviderChecks) expect(check.ledger).toBe('WT3')
  })

  it('names the variable each keyed provider needs, and spends nothing on the keyless one', () => {
    const requires = Object.fromEntries(webSearchProviderChecks.map(check => [check.id, check.requires.env ?? []]))
    expect(requires).toEqual({
      'web-tools/duckduckgo-search': [],
      'web-tools/searxng-search': ['NOTRECODE_VERIFY_SEARXNG_URL'],
      'web-tools/tavily-search': ['NOTRECODE_SECRET_TAVILY'],
      'web-tools/exa-search': ['NOTRECODE_SECRET_EXA'],
    })
    const costs = Object.fromEntries(webSearchProviderChecks.map(check => [check.id, check.cost]))
    expect(costs).toEqual({
      'web-tools/duckduckgo-search': 'none',
      'web-tools/searxng-search': 'none',
      'web-tools/tavily-search': 'tokens',
      'web-tools/exa-search': 'tokens',
    })
  })
})
