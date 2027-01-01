// pako 2.0.3 ships no type declarations; this is the one function the size test calls.
declare module 'pako' {
  export function gzip(data: Uint8Array, options?: { readonly level?: number; readonly mtime?: number }): Uint8Array
}
