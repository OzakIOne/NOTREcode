1. **Change:** Make rows **CLI × machine**, not CLI-global; add a machine column and last-seen/stale state for workers. Warn only when a signed-out/rate-limited account actually blocks a dependent profile, not for any signed-out account. Rename “spent” to “rate-limited until / unknown.” Make “Check sign-in” per account, show last checked, and disable it with “can’t check without switching” where the CLI cannot report per-account status. Use “Sign in another account” only if multi-account is supported; otherwise “Manage sign-in.” Keep Update with exact command.

2. **Drop from my round 1:** Drop standalone VS Code extension inventory and JetBrains Toolbox doctor from this page; they don’t answer CLI/account/profile dependency. Drop Homebrew doctor as an action; keep brew/npm/Nix only as installer provenance. Drop Tailscale as a CLI-health signal; keep it only as worker-machine inventory/last seen.

3. **Passive health:** Next slice. Auth status does not prove “works.” If last-real-turn ok/error/latency/age is already stored, show it read-only in Details; do not build capture in this slice. Otherwise show only “last checked.”

4. **Score:** 8/10. Strong dependency links and restrained actions; main gaps are machine scoping and account warnings that over-alert.
