# Where does a settings change save, and how does the page say so?

Portability S4 (R15): a settings page that autosaves must name the file a change lands in before the change is made,
and say which layer each value comes from. Captures: `apps/web/artifacts/r61-port/sheet-1280.png`,
`apps/web/artifacts/r61-port/sheet-390.png` (main | after | reference), `apps/web/artifacts/saving-to-*.png`.

## References

| Product                 | What it does                                                                                                                                                                                              | Source                                                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VS Code Settings editor | A `User` / `Workspace` target directly under the search box, left-aligned, as underlined tabs; a setting a layer sets reads `Modified in: User` beside its title; a coloured left bar marks modified rows | [settings docs](https://code.visualstudio.com/docs/configure/settings) (images `settings-editor-user-tab.png`, `settings-editor-workspace-tab.png`, `settings-modified.png`) |
| VS Code Profiles        | The active profile names the whole editor (`Settings (Profile: X)` in the tab, the profile badge on the gear); every User write goes to the active profile                                                | [profiles docs](https://code.visualstudio.com/docs/configure/profiles) (`profiles-editor.png`)                                                                               |
| Chrome profiles         | The profile avatar and name in the toolbar; settings changes save to that profile without asking _(recall)_                                                                                               | —                                                                                                                                                                            |

| Element                         | Best                               | notrecode before                                   | Verdict                                                                                                                                                                        |
| ------------------------------- | ---------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Target before the change        | VS Code's tab row under the search | none: every write went to the machine file         | adapt: one "Saving to" select in the same place (two targets, and one when no own profile applies), because the third and fourth layers (project, thread) are chosen elsewhere |
| Profile named                   | VS Code Profiles, Chrome           | none                                               | copy: the select's value is the profile's name                                                                                                                                 |
| Value origin                    | VS Code `Modified in:`             | `Set in <layer> · default x` under the description | keep ours (same fact, already there)                                                                                                                                           |
| A write another layer overrides | none of them says so               | silent                                             | ours: the row and the notice say which layer wins and how to write there (S1)                                                                                                  |

## Built

`Saving to  [ alex profile | This machine ]`, the page's segmented control under the search, first on General (About
moved to the end): `alex profile` (the active own profile; machine settings such as the theme still stay on this machine,
and the layer that already sets a key keeps it) or `This machine`. A built-in profile is never a target: the row then
offers `This machine` only. Skipped: VS Code's tabs (two of our four layers are not page-wide choices), the profile
badge on the gear (the Profiles section already names it).

## Visual council

Our side (b), Sol / Opus:

| Round | Change                                           | Sol | Opus | Median |
| ----- | ------------------------------------------------ | --- | ---- | ------ |
| 1     | select `alex ▾` under the search, About below it | 8   | 6    | 7      |
| 2     | `alex profile`, the select moved under About     | 8   | 7    | 7.5    |
| 3     | the select first, About at the end of General    | 8   | 7.5  | 7.75   |
| 4     | a segmented row instead of the select            | 8   | 7    | 7.5    |

Both seats would ship ours from round 3 on. Under 8, gaps left with their reason: a sticky target (the Settings
dialog's header belongs to the Settings page, not this form; a later slice), an origin line on rows at their default
(the page shows one only for modified rows, as VS Code does), shorter descriptions (each plugin's own text). DeepSeek
Flash's seat was not run: its script cannot pass images.

Plugins page, one round (Sol, Opus, Flash): ours 7, 7, 8 (median 7); every seat would ship ours. Gap all three named,
left for a later slice: a plugin row does not say which layer turned it on (`plugins.list` carries no layer; a
settings row does).
