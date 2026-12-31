/**
 * The fresh SQLite file a web test runs its kernel on, from storage's tests. The web app's tests take every helper from
 * this kit, so the app itself names no storage package (`apps-deps`, G9).
 */
export { SqlitePlatform, temporaryDatabase } from '@notrecode/storage-test/database'
