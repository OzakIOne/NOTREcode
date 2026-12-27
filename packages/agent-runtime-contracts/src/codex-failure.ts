/**
 * The Codex server filters a CLI's model catalog by that CLI's version, so an older `codex` is refused a model a newer
 * one is offered on the same login (codex 0.159.2 is refused `gpt-6.2-sol` that 0.174.0 lists, 2026-12-05). The
 * refusal reads like an entitlement, so the failure names the version as the next step.
 */
const notInCatalog = /model_not_in_accessible_catalog/i

/** A failure message Codex printed, with the recovery step when the server refused a model this CLI is not offered. */
export const codexFailureMessage = (message: string): string =>
  notInCatalog.test(message)
    ? `${message}. This Codex CLI is not offered that model; the server lists models by CLI version, so an older codex sees fewer. Run \`codex --version\` and update Codex (\`npm i -g @openai/codex@latest\` or your package manager), then run the turn again.`
    : message
