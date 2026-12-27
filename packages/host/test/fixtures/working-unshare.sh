#!/bin/sh
# Linux's `unshare` on a host that allows unprivileged user namespaces: the binary is there and the wrapper runs the
# command after its flags, so the probe sees exit 0. Copied into a temp directory under the name `unshare` by
# test/network-sandbox-userns.test.ts, which counts the calls in `unshare-probe.log` beside it.
printf 'probe\n' >> "$(dirname "$0")/unshare-probe.log"
shift 3
# No search path: the probe must name its command by an absolute path.
PATH=/nonexistent
export PATH
exec "$@"
