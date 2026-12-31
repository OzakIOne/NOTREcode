import { processState } from '@notrecode/kernel/process-state'
import type { ForgeLinks, ForgeRemarkAnchorForm } from './forge-links.ts'
import { ForgeHost } from './forge-repository.ts'
import { PullRequestNumber } from './pull-request.ts'
import { PullRequestTarget } from './pull-request-target.ts'

interface CompiledAnchorForm {
  readonly pattern: RegExp | null
  readonly prefix: string
  readonly use: ForgeRemarkAnchorForm['use']
  readonly remark: ForgeRemarkAnchorForm['remark']
}

interface CompiledLinks {
  readonly pullRequestAddress: RegExp | null
  readonly pullRequestFilesAddress: RegExp | null
  readonly remarkAnchors: ReadonlyArray<CompiledAnchorForm>
}

const compiledLinks = processState({
  key: '@notrecode/pr-cockpit/pull-request-remark-link#compiledLinks',
  make: () => new WeakMap<ForgeLinks, CompiledLinks>(),
})

const compilePattern = (pattern: string, flags: string): RegExp | null => {
  try {
    return new RegExp(pattern, flags)
  } catch {
    return null
  }
}

const compiledLinksOf = (links: ForgeLinks): CompiledLinks => {
  const held = compiledLinks.get(links)
  if (held !== undefined) {
    return held
  }
  const compiled: CompiledLinks = {
    pullRequestAddress: compilePattern(links.pullRequestAddress.pattern, links.pullRequestAddress.flags),
    pullRequestFilesAddress: compilePattern(links.pullRequestFilesAddress.pattern, links.pullRequestFilesAddress.flags),
    remarkAnchors: links.remarkAnchors.map(form => ({
      pattern: compilePattern(form.pattern, form.flags),
      prefix: form.prefix,
      use: form.use,
      remark: form.remark,
    })),
  }
  compiledLinks.set(links, compiled)
  return compiled
}

const execPattern = (pattern: RegExp | null, text: string): RegExpExecArray | null => {
  if (pattern === null) {
    return null
  }
  pattern.lastIndex = 0
  return pattern.exec(text)
}

const numberFrom = (digits: string): number | null => {
  const number = Number(digits)
  return Number.isSafeInteger(number) && number >= 1 ? number : null
}

const canonicalAnchorOf = (text: string, use: ForgeRemarkAnchorForm['use'], links: ForgeLinks): string | null => {
  for (const form of compiledLinksOf(links).remarkAnchors) {
    if (form.use !== use) {
      continue
    }
    const matched = execPattern(form.pattern, text)
    if (matched === null) {
      continue
    }
    const number = numberFrom(matched[1] ?? '')
    return number === null ? null : `${form.prefix}${number}`
  }
  return null
}

const decodePathPart = (part: string): string | null => {
  try {
    const decoded = decodeURIComponent(part)
    return decoded !== '' && !/[/\\\s]/u.test(decoded) ? decoded : null
  } catch {
    return null
  }
}

const fragmentOf = (hash: string): string | null => {
  try {
    return decodeURIComponent(hash.slice(1))
  } catch {
    return null
  }
}

const anchorOfHash = (hash: string, links: ForgeLinks): string | null => {
  if (hash === '' || hash === '#') {
    return null
  }
  const fragment = fragmentOf(hash)
  return fragment === null ? null : canonicalAnchorOf(fragment, 'anchor', links)
}

const lineAnchorOfHash = (hash: string, links: ForgeLinks): string | null => {
  if (hash === '' || hash === '#') {
    return null
  }
  const fragment = fragmentOf(hash)
  return fragment === null ? null : canonicalAnchorOf(fragment, 'line', links)
}

const parsedAddressOf = (address: string, host: ForgeHost): URL | null => {
  let parsed: URL
  try {
    parsed = new URL(address)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') {
    return null
  }
  return parsed.hostname.toLowerCase() === host.toLowerCase() ? parsed : null
}

// oxlint-disable-next-line antislop/no-export-bag -- the remark link parser: remark arrival, the detail panel and params, link presses and the domain tests parse and build remark anchors and pull request links together
export const parseRemarkAnchor = (anchor: string, links: ForgeLinks): string | null => canonicalAnchorOf(anchor, 'anchor', links)

export const remarkAnchorKindOf = (anchor: string, links: ForgeLinks): ForgeRemarkAnchorForm['remark'] | null => {
  for (const form of compiledLinksOf(links).remarkAnchors) {
    if (execPattern(form.pattern, anchor) !== null) {
      return form.remark
    }
  }
  return null
}

export const remarkAnchorOfUrl = (url: string, host: ForgeHost, links: ForgeLinks): string | null => {
  const parsed = parsedAddressOf(url, host)
  if (parsed === null) {
    return null
  }
  return (
    anchorOfHash(parsed.hash, links) ??
    (execPattern(compiledLinksOf(links).pullRequestFilesAddress, parsed.pathname) !== null ? lineAnchorOfHash(parsed.hash, links) : null)
  )
}

export interface PullRequestRemarkLink {
  readonly target: PullRequestTarget
  readonly remark: string | null
}

export const parsePullRequestRemarkLink = (address: string, host: ForgeHost, links: ForgeLinks): PullRequestRemarkLink | null => {
  const parsed = parsedAddressOf(address, host)
  if (parsed === null) {
    return null
  }
  const compiled = compiledLinksOf(links)
  const base = execPattern(compiled.pullRequestAddress, parsed.pathname)
  const code = execPattern(compiled.pullRequestFilesAddress, parsed.pathname)
  const matched = base ?? code
  if (matched === null) {
    return null
  }
  const owner = decodePathPart(matched[1] ?? '')
  const name = decodePathPart(matched[2] ?? '')
  const number = numberFrom(matched[3] ?? '')
  if (owner === null || name === null || number === null) {
    return null
  }
  const hasHash = parsed.hash !== '' && parsed.hash !== '#'
  let remark: string | null
  if (code !== null) {
    remark = hasHash ? lineAnchorOfHash(parsed.hash, links) : null
    if (remark === null) {
      return null
    }
  } else {
    remark = hasHash ? anchorOfHash(parsed.hash, links) : null
    if (hasHash && remark === null) {
      return null
    }
  }
  return {
    target: PullRequestTarget.make({
      host: ForgeHost.make(parsed.hostname.toLowerCase()),
      repository: `${owner.toLowerCase()}/${name.toLowerCase()}`,
      number: PullRequestNumber.make(number),
    }),
    remark,
  }
}
