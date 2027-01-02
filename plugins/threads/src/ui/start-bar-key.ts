/**
 * The key of the new-thread start bar. The bar reads its folder's options and the places a cloud can start in once, when it
 * mounts (`LoadOptions`, `LoadPlaces`), so a change of folder or host has to remount it: the folder is part of the key.
 */
export const startBarKey = (panel: string, host: string, project: string, hostMenuOpened: number): string =>
  `start:${panel}:${host}:${project}:${hostMenuOpened}`
