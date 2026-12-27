/**
 * Where an address leads, for the guard in front of the browser and for the sidecar that checks where a page ended up.
 * The sidecar's child loads this file before any kernel exists, so it imports nothing.
 */
const thisMachine = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** The host of a web address (`http:` or `https:`), and whether it is this machine; `undefined` for anything else. */
export const webHostOf = (address: string) => {
  if (!URL.canParse(address)) return undefined
  const { protocol, hostname } = new URL(address)

  return protocol === 'http:' || protocol === 'https:' ? { name: hostname, local: thisMachine.has(hostname) } : undefined
}
