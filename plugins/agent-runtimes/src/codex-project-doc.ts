/**
 * Codex's default `project_doc_max_bytes` set to the raised limit: a turn reads the whole project AGENTS.md (Codex keeps
 * the first 32 KiB of a longer one and drops the rest without a word). Installations change it with
 * `agent-runtimes.codexProjectDocBytes`.
 */
export const codexDefaultProjectDocBytes = 131_072

export const codexProjectDocNotice = (threadId: string, bytes: number, limit = codexDefaultProjectDocBytes) =>
  bytes > limit
    ? {
        once: `codex-project-doc:${threadId}:${bytes}:${limit}`,
        text: `AGENTS.md is ${bytes} bytes. Codex reads only the first ${limit} bytes. Raise agent-runtimes.codexProjectDocBytes to at least ${bytes} to include the rest.`,
      }
    : undefined
