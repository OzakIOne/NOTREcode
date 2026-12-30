/**
 * A cache key is a hash, a manifest key or a task name: never a path, so `/`, `.` and `..` cannot escape the prefix it
 * is stored under. The one copy of the rule: the `cache` plugin's contracts, the route this installation mounts and the
 * R2 Worker in `deploy/` all answer Turborepo's `/v8/artifacts/:hash` API, so a key one of them accepts the others must
 * too. This module imports nothing, so the Worker bundles it without the workspace behind it.
 */
const cacheKeyPattern = /^[A-Za-z0-9._-]{1,200}$/u

/** Whether a key is one this API serves: the shape, minus the two names that would name a directory. */
export const isCacheKey = (key: string): boolean => cacheKeyPattern.test(key) && key !== '.' && key !== '..'
