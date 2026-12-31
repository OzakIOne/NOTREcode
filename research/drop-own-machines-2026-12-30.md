# How should a person send a text, link or file to their own other machine in a few presses?

**Answer.** Replicate Taildrop's model: the person's own machines are targets with no share step, because they are
already one owner's fleet. In NOTREcode that fleet is the paired servers (`notre servers add`, Settings › Servers). Drop
gets one new target kind, `server` (a paired machine by name), delivered over the link paired-servers already keeps, and
one receiving kind, `self` (the owner's own inbox on that machine). The machine that receives shows the drop in its
inbox, posts the usual notification, and offers Copy for a text and Open for a link. Departures: Taildrop has no text
mode (KDE Connect and LocalSend do; the owner's case was a short text, so text is first class), and nothing auto-saves to
`~/Downloads` (a drop stays in the inbox until opened, so a file never lands on disk unasked).

Question settled: what makes "send this to my other machine" work in a few presses, and which trust step does it need?

## References

| Finding                                                     | Who                                                                     | How we know                                                                              | Constraint behind it                                               | NOTREcode today                                                                          | Verdict                                                        |
| ----------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Own devices need no extra consent; other people cannot be targeted | Taildrop                                                                | documented, <https://tailscale.com/kb/1106/taildrop> (read 2026-12-30)                    | The devices are signed in as one user: the identity is the trust  | A peer target needs a share or capability first; paired servers are not offered at all   | **Copy**: paired servers are targets, no share step            |
| Pair once with a request on one side, accept on the other   | KDE Connect, AirDrop (code for non-contacts since iOS 26.2)             | documented, <https://userbase.kde.org/KDEConnect>, <https://support.apple.com/en-us/119857> | Strangers on the same network                                      | `notre servers add` with a one-time code from `notre web login`                          | **Keep** ours: it is the same one-time pairing                 |
| CLI: `tailscale file cp <files> <host>:`                    | Taildrop                                                                | documented                                                                               | scp habits                                                         | `notre drop <target> <file>`, target is a JSON-ish id from `drop targets`                | **Adapt**: `notre drop <machine> <text or file>` by name       |
| Receive: auto-save to Downloads (mac/Windows), notification (phones), `tailscale file get` (Linux) | Taildrop                                                                | documented                                                                               | Files only                                                         | Inbox row + notification; `notre drop open --save <dir>`                                  | **Adapt**: inbox + notification; text gets Copy                |
| Plain text and links are first class; a link opens in the browser | KDE Connect ("Open on phone"), LocalSend (text message)                 | documented (KDE); LocalSend protocol page does not cover text (couldn't check)            | Phones and desktops swap URLs and codes all day                    | Text drops exist; no Copy or Open-link affordance                                        | **Copy**: Copy button for text, Open for a link               |
| Discovery on the LAN by multicast (port 53317)              | LocalSend                                                               | documented, <https://github.com/localsend/protocol>                                      | No account, same Wi-Fi                                             | Paired servers are addressed by URL (Tailscale suggestions in Add a machine…)            | **Skip**: the fleet is already addressed; no second discovery |
| Accept prompt for each incoming transfer                    | LocalSend, AirDrop                                                      | documented                                                                               | Transfers from strangers                                           | `receiveFrom` policy for peers                                                           | **Skip** for own machines (Taildrop's choice): same owner     |

## What none of them do that we need

1. The same send from an agent tool and MCP (golden rule 3): `drop.send` with a `server` target is one operation.
2. A sealed secret between machines stays a later slice: the receiving installation needs `secret:DROP_KEY` first.

## Couldn't check

- LocalSend's text-message flow (the protocol README does not cover it).
- AirDrop's own-device auto-accept (not on the page read).
