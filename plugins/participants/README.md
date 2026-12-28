# @notrecode/participants

A display name, a kind badge, a color and an optional avatar for every identity this installation sees — the local person, agents, paired devices, peers and services — plus a nickname each viewer may set for itself. Tailscale-shaped: a sensible default, editable by the identity's owner, and carried across installations. Every renderer (web, TUI, CLI) reads the same resolved profile, so a thread shows "Ada Lovelace" instead of `agent:librarian` or a raw did.

## Operations

| Operation               | Kind     | CLI (generated)                                            | What it does                                                                                                                                                                                                                                        |
| ----------------------- | -------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `participants.get`      | query    | `notre participants get [participant]`                     | One profile: name, kind, color, initials, optional avatar, where the name came from (`source`) and the `defaultName` it falls back to. Omitting `participant` answers the caller's own profile. Read-only: a client reads the ids it already holds. |
| `participants.resolve`  | query    | `notre participants resolve --ids a --ids b …`             | Up to 200 ids → profiles in the same order, in one call: one page of a thread names every author at once. More than 200 fails with `ParticipantsInputInvalid` and the split hint. Read-only.                                                        |
| `participants.set`      | mutation | `notre participants set [--name n] [--color c] [--avatar]` | Edits the caller's own row. The participant is the authenticated caller, never a field; `null` clears a field back to its default. A caller from another installation is refused: a peer edits at home.                                             |
| `participants.setFor`   | mutation | `notre participants set-for <participant> …`               | Edits a **local** identity (a token participant, a paired device, `agent:*`) for the owner of the installation. A target whose profile was announced from another installation is refused: it edits at home.                                        |
| `participants.nickname` | mutation | `notre participants nickname <participant> <name>`         | Nicknames a participant in the caller's own view: only the caller sees it (`source: 'nickname'`), and `null` removes it. For two agents or two people whose default names collide.                                                                  |
| `participants.list`     | query    | `notre participants list`                                  | Every stored profile row, with the caller's nicknames applied. Installation-wide data (who exists here and what peers announced), so the server exposes it to an `@admin` token only.                                                               |
| `participants.avatar`   | query    | `notre participants avatar <hash>`                         | The avatar bytes as base64, by the hash a profile carries. Only a hash some stored profile still references is served, so the operation is no blob oracle; an unused hash is `ParticipantsNotFound`.                                                |
| `participants.announce` | mutation | — (internal: peer only)                                    | A peer announces the signed caller's own profile after accepting a capability on a thread here. The caller is the authenticated peer, never a field; a local caller is refused.                                                                     |

One `exposeTools` declaration gives the seven local operations an agent tool, an MCP tool, a generated `notre participants …` command and a palette action; `participants.announce` stays internal to peers. Recorded session against a real `notre` on a scratch home: [plugins/participants/artifacts/participants-session.txt](../../plugins/participants/artifacts/participants-session.txt).

## Kinds and defaults

| Kind      | Who                                                                   | Default name                                     |
| --------- | --------------------------------------------------------------------- | ------------------------------------------------ |
| `human`   | The local participant or a server-token participant.                  | `$USER` when set, else the id                    |
| `agent`   | An agent participant, `agent:<preset>`.                               | the preset (`agent:librarian` → `librarian`)     |
| `device`  | A paired device, participant id `did:key:…` with no installation.     | the name pairing revealed, else `device ·<tail>` |
| `peer`    | A caller from another installation (its `installation` is set).       | `<id>@<tail of the installation>`                |
| `service` | Every other participant kind (bot, webhook, mcp, automation, worker). | the id                                           |

`name` = nickname ?? the participant's own edit ?? a peer's announcement ?? `defaultName`; `source` says which one won. Initials are the first letters of the first two words, else the first two characters, upper-cased. The color defaults to one of the palette's non-semantic hues (`cobalt`, `green`, `ink`) picked by an FNV-1a hash of the participant id, so one person keeps one color everywhere without storing it.

## Who may read and change what

1. Reads are open to a client that already holds the ids (`@default`): a name is what the thread page it renders shows.
2. Writes are author-scoped: `participants.set` and `participants.nickname` take the caller from `CurrentInvocation`; a field-named participant is never accepted.
3. `participants.setFor` and `participants.list` are `@admin`: one edits another identity, the other lists every participant (rule 11).
4. A profile is plugin data, never a kernel field: `Participant` stays `{id, kind, installation?}`. No migration touches the kernel.

## Avatars

Content-addressed rows (`participant_avatars(hash PK, media_type, bytes)`) in the plugin's SQLite. PNG, JPEG and WebP only, sniffed from the magic bytes, never taken from the declared type or a URL; SVG is refused because it can carry script. At most `maxAvatarBytes` (default 64 KiB); anything larger or mislabelled fails `ParticipantsInputInvalid` with the limit in the hint. Nothing is ever fetched from the web: an unreferenced hash stops resolving (`ParticipantsNotFound`) and is deleted in the same transaction as the write that dropped it. A client that does not cache the avatar renders initials and color instead.

## Cost: nothing until someone reads

1. Setup does no I/O and starts no fiber or timer: it decodes the config, resolves the SQLite client and reads `$USER` once. The four tables (`participant_profiles`, `participant_nicknames`, `participant_avatars`, `participant_devices`) appear with the first profile call.
2. A page read is one query for the rows, one for the caller's nicknames and one per `did:` id for a stored device name; `participants.resolve` batches all of it for up to 200 ids.
3. Device names are kept by a `finalize` on `devices.pair`/`devices.confirm` that selects only those two ids, so the relay plugin being absent costs nothing; a name that cannot be stored is logged and dropped, never failing a pairing.
4. Peer rows are capped at `maxPeerProfiles`, oldest `updatedAt` evicted first.

## Decision: on by default

On by default (`notre plugins disable participants` turns it off). The entry cost is one lazily imported module and seven exposed tools with no table, row, fiber or timer until a profile is read; off by default would leave every renderer with raw ids and a did tail in the name slot if the user ever turned it off, which defeats the feature.

## Configuration (`plugins.builtin.participants.config`)

| Key                 | Default | Meaning                                                                                                       |
| ------------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `maxAvatarBytes`    | `65536` | Largest avatar accepted, in bytes (1 KiB – 256 KiB).                                                          |
| `maxPeerProfiles`   | `1000`  | How many peer profiles are kept; the oldest announcement is evicted first (1 – 10 000).                       |
| `acceptPeerAvatars` | `true`  | Store an avatar a peer announces (pushed by a capability holder, never fetched). Off keeps the initials only. |

## Tests

`pnpm exec vitest run plugins/participants`

## Open items

1. Federation: the peer announce wiring (after `capabilities.accept`, and re-announcing after the caller's own `set`) ships with the federation step of `plans`' participant-profiles plan; the operation and its capability allowlist are here.
2. The palette ships three hues until design adds non-semantic hue tokens (`amber`, `red` and `violet` are semantic today).
3. The Settings › You page (name, color, avatar, nicknames) is the UI step of the same plan.

## Progress

1. 2026-11-26: contracts, defaults, SQLite store, plugin, exposures; runtime built-in on by default; docs, feature map row, `features.json` and the recorded CLI session.
