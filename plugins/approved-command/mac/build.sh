#!/bin/sh
set -eu

if [ $# -ne 1 ]; then
    echo "usage: build.sh <out directory>" >&2
    exit 2
fi

OUT=$1
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mkdir -p "$OUT"
BIN="$OUT/approve-command"

swiftc -O \
    "$HERE/Prompt.swift" \
    "$HERE/Request.swift" \
    "$HERE/Machines.swift" \
    "$HERE/SupportFiles.swift" \
    "$HERE/SecureEnclaveSigner.swift" \
    "$HERE/Panel.swift" \
    "$HERE/main.swift" \
    -o "$BIN"

codesign --force --options runtime --sign - --identifier dev.notrecode.approve-command "$BIN"
echo "built $BIN"
