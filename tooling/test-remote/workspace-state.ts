import { Record, Schema } from 'effect'

/**
 * pnpm records the workspace it last validated in `node_modules/.pnpm-workspace-state-v1.json`, by absolute path. A
 * worker's cached node_modules was built in an earlier run's folder, so after `worker.sh` unpacks it into this run's
 * folder every project in that file names a directory that is gone. The first `pnpm exec` or `pnpm run` a test spawns
 * then sees a stale workspace and, with pnpm 12's default `verifyDepsBeforeRun: install`, reinstalls the whole tree
 * while the other test files keep importing from it: links vanish mid-run and those files fail with "Cannot find
 * package" (2026-12-13, m1: every cache-hit batch that spawned pnpm). Re-rooting the recorded paths at the folder the
 * tree now lives in makes pnpm see the install it actually has.
 */

const projectsSchema = Schema.fromJsonString(Schema.Struct({ projects: Schema.Record(Schema.String, Schema.Json) }))
const documentSchema = Schema.fromJsonString(Schema.Json)

const moved = (input: { readonly value: string; readonly from: string; readonly to: string }) =>
  input.value === input.from ? input.to : input.value.startsWith(`${input.from}/`) ? `${input.to}${input.value.slice(input.from.length)}` : input.value

const isJsonArray = (json: Schema.JsonArray | Schema.JsonObject): json is Schema.JsonArray => Array.isArray(json)

const reroot = (input: { readonly json: Schema.Json; readonly from: string; readonly to: string }): Schema.Json => {
  const json = input.json
  if (typeof json === 'string') return moved({ value: json, from: input.from, to: input.to })
  if (json === null || typeof json !== 'object') return json
  if (isJsonArray(json)) return json.map(item => reroot({ json: item, from: input.from, to: input.to }))
  return Record.mapEntries(json, (value, key) => [
    moved({ value: key, from: input.from, to: input.to }),
    reroot({ json: value, from: input.from, to: input.to }),
  ])
}

/**
 * The state file with every path under the workspace it was recorded in moved under `root`. The recorded workspace is
 * the shortest project path: the root project, which every other project sits under. A file that is not a pnpm
 * workspace state, or already names `root`, comes back unchanged.
 */
export const rerootWorkspaceState = (input: { readonly text: string; readonly root: string }): string => {
  const projects = Schema.decodeUnknownResult(projectsSchema)(input.text)
  const document = Schema.decodeUnknownResult(documentSchema)(input.text)
  if (projects._tag === 'Failure' || document._tag === 'Failure') return input.text
  const [from] = Object.keys(projects.success.projects).toSorted((left, right) => left.length - right.length)
  if (from === undefined || from === input.root) return input.text
  return `${JSON.stringify(reroot({ json: document.success, from, to: input.root }), null, 2)}\n`
}

/** `worker.sh` pipes the unpacked state file through here: `workspace-state.ts <root> < state > state.next`. */
if (import.meta.main) {
  const [root = ''] = process.argv.slice(2)
  process.stdin.setEncoding('utf8')
  let text = ''
  for await (const chunk of process.stdin) text += String(chunk)
  process.stdout.write(root === '' ? text : rerootWorkspaceState({ text, root }))
}
