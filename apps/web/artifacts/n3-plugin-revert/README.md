# The revert confirm names the other plugins it also rewrites: capture

`pluginsRevert({ to, restoreFiles: true })` writes the entry's whole recorded file set back
(`packages/plugin-host/src/plugin-host.ts`, `revertNow`), so reverting one plugin's version overwrites another plugin's
later edit and deletes the files of a plugin added since. The confirm on Settings › Plugins › a plugin's sheet now says
which ones (`apps/web/src/web/views/plugin-manager-component.ts`, `revertScope`).

| File                       | Viewport | Shows                                                                                                                                                          |
| -------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `revert-confirm-phone.png` | 390×844  | Revert on version `2` of `greeter`: the consequence in words, then `That also restores installation/other.plugin.ts and removes installation/extra.plugin.ts.` |

## The fixture

One scratch home (`node verification/src/scratch/main.ts up`, the scripted model, no tokens; its `home` copied to
`/tmp/n19-home` so the CLI and one `mao serve` own the same history), a plugin directory written twice:

1. `greeter.plugin.ts` 1.0.0 and `other.plugin.ts` 1.0.0 — history entry `2`, which is the revert target;
2. `greeter.plugin.ts` 1.1.0, `other.plugin.ts` 1.1.0 and a new `extra.plugin.ts` 1.0.0 — entry `3`, the serving one.

`greeter` is the plugin whose sheet is open, so its two contents are the two version rows; `other` is the plugin whose
later edit version `2` holds the older content of, and `extra` is the plugin added since.

## How it was shot

```sh
NOTRECODE_HOME=/tmp/n19-home NOTRECODE_SECRET_WEB_DEV_TOKEN=<token> \
  node apps/cli/src/main.ts serve --port 0 --host 127.0.0.1 --json
NOTRECODE_SECRET_WEB_DEV_TOKEN=<token> node verification/src/scratch/main.ts shot --url <serve url> \
  --token secret:WEB_DEV_TOKEN --evidence apps/web/artifacts/n3-plugin-revert --name 01-confirm \
  --at '/?settings=plugins&plugin=greeter' --role 'tab:Plugins' \
  --select '[id="plugin-revert-2"]' \
  --expect 'That also restores installation/other.plugin.ts and removes installation/extra.plugin.ts.' \
  --viewport phone
```

The entries are the scratch history's own ids (`mao plugins history`: `2` good, `3` active), so the numbers in the
capture are not ones the page invents. Nothing was reverted: the capture is the second click's _offer_, before it.

Proof of behaviour is `apps/web/test/plugin-revert.effect.test.ts` (scene, no mocks) — the same two clicks, both the
single-file case (the confirm names nothing else) and this one.
