# What should going back to a plugin version do with a helper file another plugin also uses? (2026-12-26)

Asked neutrally first: a program loads extensions that share source files, keeps every version, and one extension goes
back. The proposed default was then debated by a council.

| System    | What it does                                                                                                      | Fate                                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Nix, Guix | A version is its whole input closure, stored by content hash once; two versions of a dependency live side by side | Adopted: the import graph's hash names the version, blobs hold each content once                                                 |
| Unison    | Code refers to its dependencies by hash, so an old definition keeps its old dependency                            | Adopted: an automatic revert runs a private copy of the old helper                                                               |
| Erlang    | Two versions of a module run together while callers move over                                                     | Adapted: one swap per save, two copies only after a revert                                                                       |
| pnpm      | A content store plus links, several versions of a package at once                                                 | Adopted: one copy per content                                                                                                    |
| Vite      | `EnvironmentModuleGraph.getModulesByFile` and each node's `importers` say who imports a file                      | Rejected as the index: each plugin source has its own graph, while the host already hashes every plugin's imports across sources |

Council, 2026-12-26: Opus 7/10, DeepSeek Flash 6/10 on the proposed default. GPT and Gemini did not sit. The decision, what
the seats changed and the known limits are in [plans/09](../plans/09-decisions.md), row External plugins X11.
