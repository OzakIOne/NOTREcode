import { Console, Effect, FileSystem, Path } from 'effect'

/**
 * A committed screenshot is evidence (golden rule 9), not a build output: a `NOTRECODE_SCREENSHOTS=1` run must not rewrite
 * a PNG for a pixel of antialiasing, or `jj diff` after two runs of the same suite is noise. A new picture replaces the
 * old one only when at least 0.1 % of its pixels changed (or the page changed size): real UI drift moves far more,
 * font rendering on another machine far less.
 */
const pixelChangeThreshold = 0.001

/** The verdict a writer reports under `NOTRECODE_SCREENSHOTS=1`: `kept` left the committed file alone. */
export interface Verdict {
  readonly keep: boolean
  /** The changed share of the pixels, `null` when the old file cannot be read as a PNG of the same size. */
  readonly ratio: number | null
  readonly reason: 'missing' | 'same-bytes' | 'same-size' | 'size-changed' | 'undecodable' | 'compared'
}

interface Decoded {
  readonly width: number
  readonly height: number
  /** Row-major RGBA, one byte per channel. */
  readonly pixels: Uint8Array
}

class PngError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PngError'
  }
}

const signature = [137, 80, 78, 71, 13, 10, 26, 10]

const channelsOf = (colorType: number): number => {
  switch (colorType) {
    case 0:
      return 1
    case 2:
      return 3
    case 4:
      return 2
    case 6:
      return 4
    default:
      throw new PngError(`unsupported PNG color type ${String(colorType)}`)
  }
}

const inflate = async (bytes: Uint8Array): Promise<Uint8Array> => {
  const stream = new DecompressionStream('deflate')
  const writer = stream.writable.getWriter()
  const copy = Uint8Array.from(bytes)
  void writer.write(copy)
  void writer.close()
  const chunks: Array<Uint8Array> = []
  let length = 0
  for await (const chunk of stream.readable) {
    const part = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
    chunks.push(part)
    length += part.length
  }
  const joined = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.length
  }
  return joined
}

const readU32 = (bytes: Uint8Array, at: number): number =>
  ((bytes[at] ?? 0) * 0x1000000 + ((bytes[at + 1] ?? 0) << 16) + ((bytes[at + 2] ?? 0) << 8) + (bytes[at + 3] ?? 0)) >>> 0

const paeth = (left: number, up: number, upLeft: number): number => {
  const estimate = left + up - upLeft
  const toLeft = Math.abs(estimate - left)
  const toUp = Math.abs(estimate - up)
  const toUpLeft = Math.abs(estimate - upLeft)
  if (toLeft <= toUp && toLeft <= toUpLeft) return left
  return toUp <= toUpLeft ? up : upLeft
}

/** Undo a PNG row filter in place (filter byte first, then `stride` bytes of samples). */
const unfilter = (filter: number, row: Uint8Array, previous: Uint8Array, bpp: number): void => {
  for (let index = 0; index < row.length; index += 1) {
    const left = index >= bpp ? (row[index - bpp] ?? 0) : 0
    const up = previous[index] ?? 0
    const upLeft = index >= bpp ? (previous[index - bpp] ?? 0) : 0
    const value = row[index] ?? 0
    switch (filter) {
      case 0:
        break
      case 1:
        row[index] = (value + left) & 0xff
        break
      case 2:
        row[index] = (value + up) & 0xff
        break
      case 3:
        row[index] = (value + ((left + up) >> 1)) & 0xff
        break
      case 4:
        row[index] = (value + paeth(left, up, upLeft)) & 0xff
        break
      default:
        throw new PngError(`unknown PNG row filter ${String(filter)}`)
    }
  }
}

/**
 * Decode an 8-bit non-interlaced PNG to RGBA. Deliberately small: Chromium writes 8-bit RGB/RGBA screenshots, and
 * anything else (a palette, 16 bits, interlaced) throws so the caller falls back to writing the new picture.
 */
export const decodePng = async (bytes: Uint8Array): Promise<Decoded> => {
  if (bytes.length < 8 || signature.some((byte, index) => bytes[index] !== byte)) throw new PngError('not a PNG')
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  let bitDepth = 0
  const compressed: Array<Uint8Array> = []
  while (offset + 8 <= bytes.length) {
    const length = readU32(bytes, offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      width = readU32(data, 0)
      height = readU32(data, 4)
      bitDepth = data[8] ?? 0
      colorType = data[9] ?? 0
      if ((data[12] ?? 0) !== 0) throw new PngError('interlaced PNG')
    } else if (type === 'IDAT') compressed.push(data)
    else if (type === 'IEND') break
  }
  if (width === 0 || height === 0) throw new PngError('PNG without a header')
  if (bitDepth !== 8) throw new PngError(`unsupported PNG bit depth ${String(bitDepth)}`)
  const channels = channelsOf(colorType)
  const raw = await inflate(concatenated(compressed))
  const stride = width * channels
  if (raw.length < (stride + 1) * height) throw new PngError('PNG pixel data is short')
  const pixels = new Uint8Array(width * height * 4)
  let previous = new Uint8Array(stride)
  for (let row = 0; row < height; row += 1) {
    const start = row * (stride + 1)
    const filter = raw[start] ?? 0
    const line = raw.slice(start + 1, start + 1 + stride)
    unfilter(filter, line, previous, channels)
    previous = line
    for (let column = 0; column < width; column += 1) {
      const source = column * channels
      const target = (row * width + column) * 4
      const red = line[source] ?? 0
      const green = channels >= 3 ? (line[source + 1] ?? 0) : red
      const blue = channels >= 3 ? (line[source + 2] ?? 0) : red
      const alpha = channels === 2 ? (line[source + 1] ?? 0) : channels === 4 ? (line[source + 3] ?? 0) : 255
      pixels[target] = red
      pixels[target + 1] = green
      pixels[target + 2] = blue
      pixels[target + 3] = alpha
    }
  }
  return { width, height, pixels }
}

const concatenated = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.length
  }
  return joined
}

/** Whether a newly captured PNG should replace `previous`; the share of channels that differ is the whole rule. */
export const verdictFor = async (previous: Uint8Array | undefined, next: Uint8Array): Promise<Verdict> => {
  if (previous === undefined) return { keep: false, ratio: null, reason: 'missing' }
  if (previous.length === next.length && previous.every((byte, index) => byte === next[index])) return { keep: true, ratio: 0, reason: 'same-bytes' }
  const [before, after] = await Promise.all([decodePng(previous).catch(() => undefined), decodePng(next).catch(() => undefined)])
  if (before === undefined || after === undefined) return { keep: false, ratio: null, reason: 'undecodable' }
  if (before.width !== after.width || before.height !== after.height) return { keep: false, ratio: null, reason: 'size-changed' }
  let changed = 0
  const pixels = before.width * before.height
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const at = pixel * 4
    if (
      before.pixels[at] !== after.pixels[at] ||
      before.pixels[at + 1] !== after.pixels[at + 1] ||
      before.pixels[at + 2] !== after.pixels[at + 2] ||
      before.pixels[at + 3] !== after.pixels[at + 3]
    )
      changed += 1
  }
  const ratio = changed / Math.max(1, pixels)
  return { keep: ratio < pixelChangeThreshold, ratio, reason: 'compared' }
}

/** Writes `bytes` over `file` unless the committed picture is the same within the threshold; reports what it did. */
export const writeScreenshot = (options: { readonly file: string; readonly bytes: Uint8Array }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const previous = (yield* fs.exists(options.file)) ? yield* fs.readFile(options.file) : undefined
    const verdict = yield* Effect.promise(() => verdictFor(previous, options.bytes))
    if (verdict.keep) return `kept ${path.basename(options.file)} (${(verdict.ratio ?? 0).toFixed(4)})`
    yield* fs.writeFile(options.file, options.bytes)
    return `rewritten ${path.basename(options.file)} (${verdict.ratio === null ? verdict.reason : verdict.ratio.toFixed(4)})`
  })

/** Reports the verdict on the console (a recorded run says which PNGs it kept). */
export const writeScreenshotReported = (options: { readonly file: string; readonly bytes: Uint8Array }) =>
  writeScreenshot(options).pipe(
    Effect.tap(report => Console.log(report)),
    Effect.asVoid,
  )
