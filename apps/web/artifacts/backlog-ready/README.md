# Ready work panel: captures

The Ready work panel (`plugins/backlog/src/ui/ready.ts`, the kind in `plugins/backlog/src/ui-metadata.ts`) on the real
app, one fixture, four cells: desktop light, phone light, desktop dark, phone dark. One row is open (the blocked item),
so each cell shows the list and what a row opens into.

| File                | Viewport | Scheme | Theme     | Seed                                                                                     | Actions                                                                                       | Settled on (`--expect`)     |
| ------------------- | -------- | ------ | --------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------- |
| `desktop-light.png` | 1280×800 | light  | `default` | 4 items: two ready, one claimed by `agent:bob`, one in progress, one blocked by `b:zadk` | `--select '#open-palette'`, `--click 'Open Ready work'`, `--select '[data-ready-row="5xfc"]'` | `blocked by b:zadk (doing)` |
| `phone-light.png`   | 390×844  | light  | `default` | the same                                                                                 | the same                                                                                      | the same                    |
| `desktop-dark.png`  | 1280×800 | dark   | `default` | the same                                                                                 | the same, after `mao config set web.theme '{"mode":"dark","name":"default"}'`                 | the same                    |
| `phone-dark.png`    | 390×844  | dark   | `default` | the same                                                                                 | the same                                                                                      | the same                    |

Shot with `node verification/src/scratch/main.ts` on a scratch home with the scripted model (no tokens,
`NOTRECODE_VERIFY_DIR=/tmp/maocode-verify-gNgHqU`, evidence kept in `/tmp/gv1-verify/evidence`), commit `81f927b67`, one
`up` … one `down` for all four cells. The fixture is written through the operations, not through the page:
`backlog.create` × 4, `backlog.move` of `b:zadk` to `doing`, `backlog.update` adding `b:5xfc`'s `depends-on b:zadk`,
and `backlog.claim` of `b:3h6a` by `{id: "agent:bob", kind: "agent"}`.

Gap: `shot` opens a fresh page per viewport and cannot press Tab/Arrow keys, so the keyboard cell of this panel (Tab
reaches the first row, Enter opens it, Enter again closes it) is proven by
`plugins/backlog/test/ready-ui.effect.test.ts` and not by a capture.
