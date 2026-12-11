OUGABOUGA

**SHOWCASE**

**1. Products to study**

1. ✓ `flutter doctor` / `brew doctor`: a checklist with one line per toolchain (✓/✗/!). Each failure comes with the exact fix command. The best "is it working" view there is.
2. ✓ Tailscale machines list: dense rows showing version, "update available" badge, last seen and per-machine state. Calm when everything is fine.
3. ✓ JetBrains Toolbox: installed vs latest, how each tool was installed, update with a channel, and a rollback.
4. ✓ `mise ls` / `mise doctor`: the active version and its source path, flagged when it is outdated or missing.

**2. Copy / skip**

1. Copy from doctor: glyph, name, a one-line reason and a copyable fix. Skip its walls of text.
2. Copy from Tailscale: badges only for things that differ from normal, and dense rows. Skip its admin bulk-select.
3. Copy from Toolbox: the update preview with old→new. Skip auto-update. Updating stays a person's decision.
4. Copy from mise: the path and install source shown together, so "why is this binary used" has an answer. Skip its CLI-only output.

**3. Layout**

1. Make it a separate **Engines** page under Settings. Profiles and Accounts link into it and don't repeat its content.
2. Use one row per engine, with machines as small chips in that row (`local 1.4.2 · w1 1.4.0 ⚠`).
3. Row: glyph, name, local version, latest, machine chips, account count, profile count, last health.
4. Expanded detail, per machine: path, install method, version, health latency and error text. Accounts get quota bars that link to the Accounts screen. Profiles are a list of links.
5. At 390 px the chips collapse into "3 machines · 1 behind".

**4. Actions**

1. Earns a place: **Test** (per row and "test all").
2. Earns a place: **Update** when outdated and the tool can drive the installer. The preview names the profiles affected.
3. Earns a place: **Copy command** for installs the tool can't drive.
4. Earns a place: **Sign in** as a link to Accounts, with the engine filled in.
5. Noise: "make profile run on it", which belongs to Profiles.
6. Noise: uninstall, a manual re-detect button, "set default", and a refresh spinner.

**5. Idea you would not think of**
Get health passively from real turns. Record the last real turn for each engine × account × machine, with ok/error and latency. The row then reads "last turn 4m ago ✓ 2.1s", so the synthetic Test is only needed for idle engines. This also answers the "nothing to do here" doubt: the page becomes where you go when a turn fails, and the failing engine, account and machine are already marked red. Add version drift across machines as a ⚠ too.

**FEEDBACK NEEDED**

1. Should passive health store per-turn errors (privacy, retention), or only the last status?
