# Plugin versions and their revert: captures

Settings › Plugins › a plugin's sheet, on the real app: `Versions` lists every version of the plugin's file that this
installation tried — its content hash, the minute it loaded, what it became (`live`, `superseded`, `rejected`,
`reverted`) and a **Revert** that asks first (`apps/web/src/web/views/plugin-manager-component.ts`).

| File                      | Viewport | Shows                                                                                                                      |
| ------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `01-versions-desktop.png` | 1280×800 | four versions: `9` live, `7`, `5`, `3` superseded, each with its hash and Revert                                           |
| `01-versions-phone.png`   | 390×844  | the same sheet at phone width                                                                                              |
| `02-confirm-desktop.png`  | 1280×800 | Revert on `7`: the consequence in words, then Revert and Cancel                                                            |
| `02-confirm-phone.png`    | 390×844  | the same confirm, wrapped under its version, both buttons 44 px or taller                                                  |
| `03-reverted-desktop.png` | 1280×800 | after the confirm: `11` live, `9` reverted with its reason, and the notice `Reverted greeter to version 11 · generation 3` |
| `03-reverted-phone.png`   | 390×844  | the same, after a second revert                                                                                            |

## How they were shot

One scratch home (`node verification/src/scratch/main.ts up`), a hot plugin file whose content changed twice, and
`mao serve` on that home — the host that registers the plugin API modules a plugin file imports, which the dev web
server does not:

```sh
node verification/src/scratch/main.ts up --evidence /tmp/x2-evidence
# home/plugins/greeter.plugin.ts, three contents: 1.0.0, 1.2.0, back to 1.0.0's content
NOTRECODE_HOME=<scratch>/home NOTRECODE_SECRET_WEB_DEV_TOKEN=<token> \
  node apps/cli/src/main.ts serve --port 0 --host 127.0.0.1 --json
node verification/src/scratch/main.ts shot --url <serve url> --token secret:X2 \
  --evidence apps/web/artifacts/plugin-revert --name 01-versions \
  --at '/?settings=plugins&plugin=greeter' --role 'tab:Plugins' --expect 'superseded' --viewport both
node verification/src/scratch/main.ts shot … --name 02-confirm … \
  --select '[id="plugin-revert-7"]' --expect 'Revert to the previous version?'
node verification/src/scratch/main.ts shot … --name 03-reverted … \
  --select '[id="plugin-revert-9"]' --select '#page-dialog-confirm' --expect 'Reverted greeter to version'
```

The entries are the scratch history's own: ids `3`, `5`, `7`, `9`, `11` are attempts that home recorded, so the numbers
in the captures are not something the page invents. Each revert was a real `plugins.revert` with `restoreFiles: true`,
which is why the sheet's `Version` fact moves from `1.2.0+67f969aa10a6` to `1.0.0+38d7d25e9804`.

Proof of behaviour is `apps/web/test/plugin-revert.effect.test.ts` (scene and story, no mocks); these captures are the
same two clicks on the running app.
