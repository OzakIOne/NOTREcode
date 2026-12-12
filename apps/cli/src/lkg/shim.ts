const singleQuoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * `mao-lkg`: a POSIX shell launcher that runs the current last-known-good build. It reads only the store (the `current`
 * file and that version's directory) and never resolves anything from a checkout, the package manager or PATH apart from
 * `node` when the recorded one is gone. `NOTRECODE_HOME` / `NOTRECODE_LKG_ROOT` override the home it was installed for.
 */
export const shimScript = (options: { readonly home: string; readonly root: string }) => `#!/bin/sh
# mao-lkg: run the last known good mao build (written by \`mao lkg install-shim\`).
# Self-contained on purpose: it runs only what the LKG store holds, so it works when the main build is broken.
set -eu

if [ -n "\${NOTRECODE_LKG_ROOT:-}" ]; then
  ROOT="$NOTRECODE_LKG_ROOT"
elif [ -n "\${NOTRECODE_HOME:-}" ]; then
  ROOT="$NOTRECODE_HOME/lkg"
else
  ROOT=${singleQuoted(options.root)}
fi
if [ -z "\${NOTRECODE_HOME:-}" ]; then NOTRECODE_HOME=${singleQuoted(options.home)}; fi

ID="$(cat "$ROOT/current" 2>/dev/null || true)"
if [ -z "$ID" ]; then
  echo "mao-lkg: no last known good build in $ROOT" >&2
  echo "hint: promote one from a working checkout: mao lkg promote" >&2
  exit 1
fi
DIR="$ROOT/versions/$ID"
if [ ! -f "$DIR/manifest.json" ]; then
  echo "mao-lkg: $DIR is missing; the store is inconsistent" >&2
  echo "hint: write the name of another directory under $ROOT/versions into $ROOT/current, or promote again: mao lkg promote" >&2
  exit 1
fi

export NOTRECODE_HOME NOTRECODE_LKG_ROOT="$ROOT" NOTRECODE_LKG_ID="$ID"
if [ "\${NOTRECODE_LKG_RUNTIME:-}" != node ]; then
  for BINARY in "$DIR/dist/mao-bun-bytecode" "$DIR/dist/mao-bun"; do
    if [ -x "$BINARY" ]; then exec "$BINARY" "$@"; fi
  done
fi
NODE="$(cat "$DIR/node-path" 2>/dev/null || true)"
if [ ! -x "$NODE" ]; then NODE="$(command -v node || true)"; fi
if [ -z "$NODE" ]; then
  echo "mao-lkg: no node runtime (the recorded one is gone and node is not on PATH)" >&2
  echo "hint: install Node 24, or put it on PATH, then run mao-lkg again" >&2
  exit 1
fi
exec "$NODE" --max-semi-space-size=2 "$DIR/dist/mao.mjs" "$@"
`
