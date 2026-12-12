#!/bin/sh
# Starts the fleet worker inside a Firecracker microVM made by the maocode `microvm` provider. Bake it into the rootfs
# (rootfsImage) as /sbin/init, or run it from your own init, with `mao` (or a `mao` wrapper around Node and the bundled
# worker) on PATH. Works on a busybox-only rootfs: as PID 1 it mounts what it needs and installs busybox's applets.
#
# The host PUTs one MMDS document per boot: {"maocode":{"machineId","coordinatorUrl","slots","tools","labels","network",
# "token"}}. The kernel configures eth0 from the `ip=` boot argument. MMDS V2 needs a session token first. The enrollment
# token goes from MMDS into the worker's environment only: it is never written to the guest's disk or put on a command
# line.
#
# It stays the worker's parent and keeps watching MMDS: a VM restored from a snapshot of another machine (compute.fork)
# gets a new document. Then it stops the worker it inherited, moves eth0 to `network` ("<address>/<bits> <gateway>")
# when set, and starts this machine's worker with the new token.
#
# NOTRECODE_MMDS_URL, NOTRECODE_MMDS_POLL_SECONDS and NOTRECODE_GUEST_PATH override the MMDS address, the poll interval and
# put directories first on PATH (tests run it outside a VM).
set -eu
PATH=${NOTRECODE_GUEST_PATH:+$NOTRECODE_GUEST_PATH:}/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
export PATH

if [ "$$" = 1 ]; then
  if ! command -v mount >/dev/null 2>&1 && [ -x /bin/busybox ]; then /bin/busybox --install -s /bin; fi
  mount -t proc proc /proc 2>/dev/null || true
  mount -t sysfs sysfs /sys 2>/dev/null || true
  mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
  mount -t tmpfs tmpfs /tmp 2>/dev/null || true
  ip link set lo up 2>/dev/null || true
fi

# MMDS answers on eth0 once a route to it exists.
ip route add 169.254.169.254 dev eth0 2>/dev/null || true

mmds=${NOTRECODE_MMDS_URL:-http://169.254.169.254}
poll=${NOTRECODE_MMDS_POLL_SECONDS:-1}
export mmds poll

# Prints one line of shell assignments (values single-quoted) each time the document carries a new token.
if command -v curl >/dev/null 2>&1; then
  watch_document() {
    session=''
    last=''
    quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
    while :; do
      if [ -z "$session" ]; then session=$(curl -sf --max-time 3 -X PUT "$mmds/latest/api/token" -H 'X-metadata-token-ttl-seconds: 21600' || true); fi
      if [ -n "$session" ]; then
        get() { curl -sf --max-time 3 -H "X-metadata-token: $session" "$mmds/maocode/$1"; }
        if token=$(get token) && [ -n "$token" ]; then
          if [ "$token" != "$last" ]; then
            last=$token
            printf 'NOTRECODE_ENROLLMENT_TOKEN=%s machine_id=%s coordinator_url=%s slots=%s tools=%s labels=%s network=%s\n' \
              "$(quote "$token")" "$(quote "$(get machineId)")" "$(quote "$(get coordinatorUrl)")" "$(quote "$(get slots)")" \
              "$(quote "$(get tools)")" "$(quote "$(get labels || true)")" "$(quote "$(get network || true)")"
          fi
        else
          # A restored VM's MMDS forgets the source's sessions: open a new one.
          session=''
        fi
      fi
      sleep "$poll"
    done
  }
else
  # No curl: one Node process polls with fetch and prints the same lines. Every request is bounded: after a restore
  # from a snapshot, a kept-alive connection to the source VM's MMDS never answers.
  watch_document() {
    node -e '
      const base = globalThis.process.env.mmds
      const every = Number(globalThis.process.env.poll) * 1000
      const quote = value => "\x27" + String(value).replaceAll("\x27", "\x27\"\x27\"\x27") + "\x27"
      const names = { token: "NOTRECODE_ENROLLMENT_TOKEN", machineId: "machine_id", coordinatorUrl: "coordinator_url", slots: "slots", tools: "tools", labels: "labels", network: "network" }
      let session = ""
      let last = ""
      // Said once per change on the console, so a guest that stops hearing MMDS leaves a trace.
      let problem = ""
      const report = now => { if (now !== problem) console.error("maocode-guest-init: " + (now || "MMDS answers")); problem = now }
      const once = async () => {
        if (session === "") session = await (await fetch(base + "/latest/api/token", { method: "PUT", headers: { "X-metadata-token-ttl-seconds": "21600" }, signal: AbortSignal.timeout(3000) })).text()
        const answer = await fetch(base + "/maocode", { headers: { "X-metadata-token": session, Accept: "application/json" }, signal: AbortSignal.timeout(3000) })
        if (answer.status === 401) session = ""
        if (!answer.ok) return report("MMDS answered " + answer.status)
        report("")
        const doc = await answer.json()
        if (!doc.token || doc.token === last) return
        last = doc.token
        console.log(Object.entries(names).map(([key, name]) => name + "=" + quote(doc[key] ?? "")).join(" "))
      }
      const loop = async () => {
        for (;;) {
          await once().catch(error => { session = ""; report("MMDS poll failed: " + (error?.cause?.code ?? error?.name ?? error)) })
          await new Promise(resolve => setTimeout(resolve, every))
        }
      }
      loop()
    '
  }
fi

mkdir -p /tmp/maocode-worker
worker=''
watch_document | while IFS= read -r document; do
  eval "$document"
  export NOTRECODE_ENROLLMENT_TOKEN
  if [ -n "$worker" ]; then
    # The inherited worker speaks as the source machine: no graceful leave (it could block on a dead connection, or
    # reach the coordinator as the source), just gone.
    kill -9 "$worker" 2>/dev/null || true
    wait "$worker" 2>/dev/null || true
    echo "maocode-guest-init: stopped the inherited worker" >&2
  fi
  # A restored copy sits behind a new tap: forget the source's neighbours.
  ip neigh flush dev eth0 2>/dev/null || true
  if [ -n "$network" ]; then
    ip addr flush dev eth0 2>/dev/null || true
    ip addr add "${network% *}" dev eth0 || echo "maocode-guest-init: could not move eth0 to ${network% *}" >&2
    ip route add default via "${network#* }" dev eth0 2>/dev/null || true
    ip route add 169.254.169.254 dev eth0 2>/dev/null || true
  fi
  # shellcheck disable=SC2086 # labels is one comma-separated word or empty.
  mao worker join "$coordinator_url" --id "$machine_id" --home /tmp/maocode-worker \
    --slots "$slots" --tools "$tools" ${labels:+--labels "$labels"} &
  worker=$!
  unset NOTRECODE_ENROLLMENT_TOKEN
  echo "maocode-guest-init: started the worker of $machine_id" >&2
done
