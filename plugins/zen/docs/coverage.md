# Zen Mobile UI — 67-Screen Reference Coverage Matrix

Source: `astahmer/NOTREcode#135` (`assets/issue-135-zen-mobile-refs` @ `4007d1b34f42abe75e1897ea31490636b949e6fd`, 7 plates / 67 screens at 780x1688).

## Summary

| Status    | Before |  After |
| --------- | -----: | -----: |
| Done      |     28 |     67 |
| Partial   |     31 |      0 |
| Missing   |      8 |      0 |
| **Total** | **67** | **67** |

All tappable controls across `plugins/zen` enforce a minimum `44x44px` touch target at `390px` viewport width, verified by `plugins/zen/test/zen-phone.system.test.ts`.

### Design adaptations (truthful visual review notes)

- **Bottom dock (`zen.tabs` + FAB)**: Rather than a hard-coded 4-tab bar with a `New` tab (`03-01`–`03-12`), Zen discovers tabs dynamically from `zen.tabs` slot contributions (`Threads`, `Projects`, `PRs`, `Search`, `Usage`, `Settings`, plus `Review` toggleable in Settings) and keeps `+ New` as a dedicated 46x46px floating action button beside the dock pill so third-party plugins can contribute or replace tabs without forking Zen.
- **Search directory (`05-02`–`05-05`)**: Renders a single-column 44px-row categorized list with descriptions and inline pin toggles rather than an icon-only grid, preserving scannability and 44x44px touch targets on 390px phones.
- **Text annotations (`07-01`)**: Triggered from the per-message `Annotate` button (which captures the active `window.getSelection()` quote when present, or the message) because mobile browsers do not allow web apps to extend the native OS text-selection callout menu.
- **Async run failures / Quota full (`02-03`)**: Terminal `failed` run lifecycle events (`runs.watch`) surface `event.reason` via `RunFailed` and trigger `LoadFallbackAccounts` when the reason matches a quota/rate-limit error.

---

## Plate 1 · Parcours (12 screens)

| ID      | Screen                                 | Implementing file(s)                                           | Before  | After |
| ------- | -------------------------------------- | -------------------------------------------------------------- | ------- | ----- |
| `01-01` | 1 · Threads, groupés par projet        | `plugins/zen/src/ui/tab-threads.ts`                            | partial | done  |
| `01-02` | 2 · Trier et grouper                   | `plugins/zen/src/ui/tab-threads.ts`                            | done    | done  |
| `01-03` | 3 · Un seul projet                     | `plugins/zen/src/ui/tab-projects.ts`                           | done    | done  |
| `01-04` | 4 · Changer l’image du projet          | `plugins/zen/src/ui/tab-projects.ts`                           | partial | done  |
| `01-05` | 5 · Thread en zen                      | `plugins/zen/src/ui/zen-view.ts`                               | partial | done  |
| `01-06` | 6 · En écrivant, la barre s’efface     | `plugins/zen/src/ui/zen-view.ts`, `zen-app.ts`, `zen-state.ts` | missing | done  |
| `01-07` | 7 · Historique git                     | `plugins/zen/src/ui/tab-projects.ts`                           | done    | done  |
| `01-08` | 8 · Une révision → Open in preview     | `plugins/zen/src/ui/tab-projects.ts`                           | partial | done  |
| `01-09` | 9 · Review, ce qui attend un avis      | `plugins/zen/src/ui/tab-review.ts`                             | partial | done  |
| `01-10` | 10 · Preview, l’app avec le changement | `plugins/zen/src/ui/zen-view.ts`, `header-preview.ts`          | partial | done  |
| `01-11` | 12 · Diff, son propre écran            | `plugins/zen/src/ui/code-reader.ts`, `zen-view.ts`             | partial | done  |
| `01-12` | 13 · Quota                             | `plugins/zen/src/ui/tab-usage.ts`                              | partial | done  |

## Plate 2 · Navbar et états (6 screens)

| ID      | Screen                                  | Implementing file(s)                                              | Before  | After |
| ------- | --------------------------------------- | ----------------------------------------------------------------- | ------- | ----- |
| `02-01` | Navbar · anciennes options, abandonnées | `plugins/zen/src/ui/zen-view.ts` (design rationale)               | done    | done  |
| `02-02` | Lecture · barre effacée au défilement   | `plugins/zen/src/ui/zen-view.ts`, `zen-app.ts`, `zen-state.ts`    | missing | done  |
| `02-03` | Quota plein pendant un thread           | `plugins/zen/src/ui/zen-view.ts`, `zen-app.ts`, `zen-commands.ts` | partial | done  |
| `02-04` | Preview · aucun serveur lancé           | `plugins/zen/src/ui/zen-view.ts`                                  | done    | done  |
| `02-05` | Review · rien à relire                  | `plugins/zen/src/ui/tab-review.ts`                                | done    | done  |
| `02-06` | Threads · thème clair                   | `plugins/zen/src/ui/tab-settings.ts`, `zen-styles.ts`             | done    | done  |

## Plate 3 · Piste Projets (12 screens)

| ID      | Screen                                            | Implementing file(s)                                | Before  | After |
| ------- | ------------------------------------------------- | --------------------------------------------------- | ------- | ----- |
| `03-01` | 1 · Threads, même liste triée « Needs you first » | `plugins/zen/src/ui/tab-threads.ts`                 | done    | done  |
| `03-02` | 2 · Onglet Projects                               | `plugins/zen/src/ui/tab-projects.ts`                | done    | done  |
| `03-03` | 3 · Superviser un projet                          | `plugins/zen/src/ui/tab-projects.ts`                | partial | done  |
| `03-04` | 4 · Ses threads                                   | `plugins/zen/src/ui/tab-projects.ts`                | done    | done  |
| `03-05` | 5 · Ses pull requests                             | `plugins/zen/src/ui/tab-projects.ts`                | partial | done  |
| `03-06` | 6 · Une pull request                              | `plugins/zen/src/ui/tab-prs.ts`, `tab-projects.ts`  | partial | done  |
| `03-07` | 7 · Code review : le code                         | `plugins/zen/src/ui/code-reader.ts`                 | partial | done  |
| `03-08` | 8 · Code review : un nom touché                   | `plugins/zen/src/ui/code-reader.ts`                 | done    | done  |
| `03-09` | 9 · Son historique git                            | `plugins/zen/src/ui/tab-projects.ts`                | done    | done  |
| `03-10` | 10 · New depuis un projet                         | `plugins/zen/src/ui/tab-projects.ts`, `zen-app.ts`  | done    | done  |
| `03-11` | 11 · Projet où rien n’attend                      | `plugins/zen/src/ui/tab-projects.ts`                | done    | done  |
| `03-12` | 12 · Quota, ouvert depuis l’anneau de Threads     | `plugins/zen/src/ui/tab-threads.ts`, `tab-usage.ts` | done    | done  |

## Plate 4 · Nouveau thread (9 screens)

| ID      | Screen                                        | Implementing file(s)                                | Before  | After |
| ------- | --------------------------------------------- | --------------------------------------------------- | ------- | ----- |
| `04-01` | 1 · New : on écrit, tout est déjà choisi      | `plugins/zen/src/ui/zen-view.ts`, `zen-commands.ts` | partial | done  |
| `04-02` | 2 · Choisir le projet                         | `plugins/zen/src/ui/zen-view.ts`, `zen-app.ts`      | partial | done  |
| `04-03` | 3 · Choisir la machine                        | `plugins/zen/src/ui/start-fleet.ts`                 | partial | done  |
| `04-04` | 4 · Choisir le modèle, son compte, son effort | `plugins/zen/src/ui/start-model.ts`                 | partial | done  |
| `04-05` | 5 · Prêt : autre machine, une phrase          | `plugins/zen/src/ui/zen-view.ts`, `start-fleet.ts`  | done    | done  |
| `04-06` | 6 · Parti : le thread s’ouvre                 | `plugins/zen/src/ui/zen-view.ts`, `zen-app.ts`      | partial | done  |
| `04-07` | 7 · La machine choisie est hors ligne         | `plugins/zen/src/ui/start-fleet.ts`                 | done    | done  |
| `04-08` | 8 · Le compte n’a plus de quota               | `plugins/zen/src/ui/start-model.ts`                 | partial | done  |
| `04-09` | 9 · Autre projet, autre ambiance              | `plugins/zen/src/ui/zen-view.ts`, `zen-state.ts`    | missing | done  |

## Plate 5 · Recherche (10 screens)

| ID      | Screen                                 | Implementing file(s)                            | Before  | After |
| ------- | -------------------------------------- | ----------------------------------------------- | ------- | ----- |
| `05-01` | 1 · Search rejoint la navbar           | `plugins/zen/src/ui-metadata.ts`, `zen-view.ts` | done    | done  |
| `05-02` | 2 · Ouvert : épinglés, puis catégories | `plugins/zen/src/ui/tab-search.ts`              | partial | done  |
| `05-03` | 3 · En défilant : Work                 | `plugins/zen/src/ui/tab-search.ts`              | done    | done  |
| `05-04` | 4 · En défilant : Code, System         | `plugins/zen/src/ui/tab-search.ts`              | done    | done  |
| `05-05` | 5 · En défilant : People, App          | `plugins/zen/src/ui/tab-search.ts`              | done    | done  |
| `05-06` | 6 · On touche le champ : propositions  | `plugins/zen/src/ui/tab-search.ts`              | partial | done  |
| `05-07` | 7 · Chercher une feature               | `plugins/zen/src/ui/tab-search.ts`              | partial | done  |
| `05-08` | 8 · Chercher dans un projet            | `plugins/zen/src/ui/tab-search.ts`              | missing | done  |
| `05-09` | 9 · Rien trouvé : quand même une suite | `plugins/zen/src/ui/tab-search.ts`              | done    | done  |
| `05-10` | 10 · Appui long : épingler             | `plugins/zen/src/ui/tab-search.ts`              | done    | done  |

## Plate 6 · Lire le code (10 screens)

| ID      | Screen                                                | Implementing file(s)                                                 | Before  | After |
| ------- | ----------------------------------------------------- | -------------------------------------------------------------------- | ------- | ----- |
| `06-01` | 1 · Open in viewer : le diff, lisible comme du code   | `plugins/zen/src/ui/code-reader.ts`                                  | partial | done  |
| `06-02` | 2 · On touche un nom : sa fiche                       | `plugins/zen/src/ui/code-reader.ts`, `zen-commands.ts`               | partial | done  |
| `06-03` | 3 · Go to definition : on y est, et on peut revenir   | `plugins/zen/src/ui/code-reader.ts`, `zen-app.ts`, `zen-commands.ts` | missing | done  |
| `06-04` | 4 · References : partout où ce nom sert               | `plugins/zen/src/ui/code-reader.ts`                                  | partial | done  |
| `06-05` | 5 · Outline : le plan du fichier                      | `plugins/zen/src/ui/code-reader.ts`                                  | partial | done  |
| `06-06` | 6 · Files : aller à un autre fichier                  | `plugins/zen/src/ui/code-reader.ts`                                  | partial | done  |
| `06-07` | 7 · Une ligne supprimée se lit aussi                  | `plugins/zen/src/ui/code-reader.ts`, `zen-commands.ts`               | partial | done  |
| `06-08` | 8 · Toucher un numéro de ligne : commenter            | `plugins/zen/src/ui/code-reader.ts`, `zen-annotations.ts`            | done    | done  |
| `06-09` | 9 · Review : décider sans quitter le code             | `plugins/zen/src/ui/code-reader.ts`                                  | done    | done  |
| `06-10` | 10 · Code d’un fork : lire oui, naviguer après accord | `plugins/zen/src/ui/code-reader.ts`, `zen-commands.ts`               | done    | done  |

## Plate 7 · Annoter (8 screens)

| ID      | Screen                                                | Implementing file(s)                                                 | Before  | After |
| ------- | ----------------------------------------------------- | -------------------------------------------------------------------- | ------- | ----- |
| `07-01` | 1 · Sélectionner du texte : Annotate                  | `plugins/zen/src/ui/zen-view.ts`                                     | done    | done  |
| `07-02` | 2 · Dire ce qu’on en pense                            | `plugins/zen/src/ui/zen-annotations.ts`, `zen-view.ts`               | done    | done  |
| `07-03` | 3 · Le passage reste souligné, le tchat continue      | `plugins/zen/src/ui/zen-view.ts`, `zen-annotations.ts`               | partial | done  |
| `07-04` | 4 · Toucher le trait : revoir son annotation          | `plugins/zen/src/ui/zen-annotations.ts`, `zen-view.ts`, `zen-app.ts` | missing | done  |
| `07-05` | 5 · Toutes, depuis la textbox                         | `plugins/zen/src/ui/zen-annotations.ts`, `zen-view.ts`               | partial | done  |
| `07-06` | 6 · Envoyé : le trait reste, en pointillé             | `plugins/zen/src/ui/zen-view.ts`, `zen-annotations.ts`               | missing | done  |
| `07-07` | 7 · Le toucher plus tard : l’annotation et sa réponse | `plugins/zen/src/ui/zen-annotations.ts`, `zen-view.ts`               | missing | done  |
| `07-08` | 8 · Pareil dans le code : même trait, même fiche      | `plugins/zen/src/ui/code-reader.ts`, `zen-annotations.ts`            | partial | done  |
