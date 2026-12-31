// oxlint-disable-next-line antislop/no-export-bag -- the files listing text seam: the files view, file tree and tests read the count, limit and incomplete tree sentences together
export const filesListedTextOf = (filesCount: number, totalFiles: number | null | undefined, truncated: boolean): string => {
  const count = filesCount.toLocaleString('en-US')
  if (truncated && totalFiles !== null && totalFiles !== undefined) {
    return `${count} of ${totalFiles.toLocaleString('en-US')} files`
  }
  if (truncated) {
    return `The first ${count} ${filesCount === 1 ? 'file' : 'files'}`
  }
  return `${count} ${filesCount === 1 ? 'file' : 'files'}`
}

export const filesLimitSentence = (forgeName: string, fileListLimit: number): string =>
  `${forgeName} lists at most ${fileListLimit.toLocaleString('en-US')} files, so the rest are not shown.`

export const fileTreeIncompleteTextOf = (options: {
  readonly filesCount: number
  readonly totalFiles: number | null | undefined
  readonly truncated: boolean
  readonly limitReached: boolean
  readonly forgeName: string
  readonly fileListLimit: number
}): string | null => {
  if (!options.truncated) {
    return null
  }
  const listed = filesListedTextOf(options.filesCount, options.totalFiles, true)
  const onlyLoaded = `${listed}; the tree lists only the files loaded so far.`
  return options.limitReached ? `${onlyLoaded} ${filesLimitSentence(options.forgeName, options.fileListLimit)}` : onlyLoaded
}
