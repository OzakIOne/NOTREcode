/* oxlint-disable antislop/no-export-bag -- Zen mode preference and route URL helpers */

import { Schema } from 'effect'

export const ZEN_MODE_STORAGE_KEY = 'notrecode.ui.mode'

export const ZEN_PREFS_STORAGE_KEY = 'notrecode.zen.prefs'

/** Dynamic per-device hidden slot item ids (tabs, header actions, new-thread controls). */
export const ZenUiPrefs = Schema.Struct({
  hiddenItems: Schema.Array(Schema.String),
})

export type ZenUiPrefsValue = typeof ZenUiPrefs.Type

export const defaultZenUiPrefs: ZenUiPrefsValue = {
  hiddenItems: ['zen.tab.review'],
}

const StoredZenUiPrefs = Schema.Struct({
  hiddenItems: Schema.optionalKey(Schema.Array(Schema.String)),
})

const decodeStoredZenUiPrefs = Schema.decodeUnknownOption(Schema.fromJsonString(StoredZenUiPrefs))

export const readZenUiPrefs = (): ZenUiPrefsValue => {
  try {
    const raw = globalThis.localStorage?.getItem(ZEN_PREFS_STORAGE_KEY) ?? ''
    const decoded = decodeStoredZenUiPrefs(raw)
    if (decoded._tag === 'None') return defaultZenUiPrefs
    return {
      hiddenItems: decoded.value.hiddenItems ?? defaultZenUiPrefs.hiddenItems,
    }
  } catch {
    return defaultZenUiPrefs
  }
}

export const writeZenUiPrefs = (prefs: ZenUiPrefsValue): void => {
  try {
    globalThis.localStorage?.setItem(ZEN_PREFS_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    return
  }
}

export const toggleHiddenItem = (hiddenItems: ReadonlyArray<string>, id: string): ReadonlyArray<string> =>
  hiddenItems.includes(id) ? hiddenItems.filter(entry => entry !== id) : [...hiddenItems, id]

export type UiMode = 'zen' | 'full'

const isUiMode = (value: string | null): value is UiMode => value === 'zen' || value === 'full'

export const readStoredMode = (): UiMode | null => {
  try {
    const value = globalThis.localStorage?.getItem(ZEN_MODE_STORAGE_KEY) ?? null
    return isUiMode(value) ? value : null
  } catch {
    return null
  }
}

export const writeStoredMode = (mode: UiMode): void => {
  try {
    globalThis.localStorage?.setItem(ZEN_MODE_STORAGE_KEY, mode)
  } catch {
    return
  }
}

/** Zen is strictly phone-only: desktop viewports always open the full workspace, even on `/?zen=1`. */
export const shouldOpenZenRoute = (input: { readonly search: string; readonly storedMode: UiMode | null; readonly isPhoneViewport: boolean }): boolean => {
  if (!input.isPhoneViewport) return false
  const params = new URLSearchParams(input.search)
  if (params.has('full')) return false
  if (params.has('zen')) return true
  return input.storedMode === 'zen'
}

const withThread = (params: URLSearchParams, threadId: string | undefined): void => {
  if (threadId === undefined) return
  if (threadId === '') {
    params.delete('thread')
    return
  }
  params.set('thread', threadId)
}

export const buildZenUrl = (input: { readonly search: string; readonly threadId?: string | undefined }): string => {
  const params = new URLSearchParams(input.search)
  params.set('zen', '1')
  params.delete('full')
  withThread(params, input.threadId)
  return `/?${params.toString()}`
}

export const buildFullUrl = (input: { readonly search: string; readonly threadId?: string | undefined }): string => {
  const params = new URLSearchParams(input.search)
  params.set('full', '1')
  params.delete('zen')
  withThread(params, input.threadId)
  return `/?${params.toString()}`
}

export const readInitialThreadId = (search: string): string => new URLSearchParams(search).get('thread') ?? ''
