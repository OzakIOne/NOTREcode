/** The page may only run its own bundle and talk to its own origin; a fragment-delivered code never reaches a `Referer`. */
export const pageSecurityHeaders = {
  // `data:` scripts are the plugin UI modules (`docklayout/sources.ts` imports each plugin's own code as a data: module),
  // which a served page has no build step to serve from a path. `default-src` still refuses every other scheme.
  // `'wasm-unsafe-eval'` lets one of those modules run WebAssembly it carries; `eval` of a string stays refused.
  'content-security-policy':
    "default-src 'self'; script-src 'self' data: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
} as const

// Both dev entries boot against a separate runtime port, while a served page shares the runtime's origin. So whatever
// `'self'` lets a served page load from the runtime (pictures, media, frames, connections) names that session's origin
// here too. Scripts and styles stay the page's own, and Vite's same-origin hot reload needs no wildcard.
export const devPageSecurityHeaders = (transport: string) => {
  const runtime = new URL(transport)
  const http = runtime.origin
  runtime.protocol = runtime.protocol === 'https:' ? 'wss:' : 'ws:'

  return {
    ...pageSecurityHeaders,
    'content-security-policy': pageSecurityHeaders['content-security-policy']
      .replace("default-src 'self'", `default-src 'self' ${http}`)
      .replace("img-src 'self'", `img-src 'self' ${http}`)
      .replace("connect-src 'self'", `connect-src 'self' ${http} ${runtime.origin}`),
  }
}
