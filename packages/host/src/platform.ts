/**
 * The platform the module runs in (`darwin`, `linux`, `win32`) or `unknown` off Node. Read from `globalThis` so this
 * module imports no `node:*`: the home rule needs a platform, and a worker or browser bundle that imports only the home
 * rule must stay free of the Node adapter (`packages/host/src/node.ts`, which holds the one `node:os` import) so a
 * workerd build keeps no `node:` import.
 */
export const runtimePlatform = (): string => globalThis.process?.platform ?? 'unknown'
