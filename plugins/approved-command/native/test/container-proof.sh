#!/bin/sh
# FOR THROWAWAY MACHINES ONLY. This script builds a throwaway Docker image,
# boots systemd in a privileged throwaway container with no host path mounted,
# installs the real socket and service units there, and deletes the container,
# image and temp folder when it finishes. Never run it on a real machine.
set -eu

if [ "${1:-}" = "--inside" ]; then
  set -eu
  echo "inside: $(systemd --version | head -1)"
  echo "inside: kernel $(uname -r)"

  /usr/bin/openssl ecparam -name prime256v1 -genkey -noout -out /home/demo/approver.key
  chown demo:demo /home/demo/approver.key
  chmod 0600 /home/demo/approver.key
  /usr/bin/openssl ec -in /home/demo/approver.key -pubout -outform DER 2>/dev/null | /usr/bin/base64 -w0 > /tmp/approver.pub.b64

  INIT_OUT=$(/usr/local/libexec/notrecode-approved-command init \
    --machine proof-machine --uid 4242 --approver /tmp/approver.pub.b64 \
    --unit demo.service --unit barename.service --unit userprog.service --unit tmparg.service --unit relservice.service)
  printf '%s\n' "$INIT_OUT" | sed 's/^/init: /'
  printf '%s\n' "$INIT_OUT" | grep -q '^machine-key: '
  printf '%s\n' "$INIT_OUT" | grep -q '^approver-key: '
  printf '%s\n' "$INIT_OUT" | grep -q '^machine-public-key: '
  stat -c 'helper folder: %a %U %n' /etc/notrecode-approved-command
  stat -c 'helper key: %a %U %n' /etc/notrecode-approved-command/helper.key

  sed 's/@USER@/demo/' /src/systemd/notrecode-approved-command.socket > /etc/systemd/system/notrecode-approved-command.socket
  cp /src/systemd/notrecode-approved-command.service /etc/systemd/system/notrecode-approved-command.service
  chmod 0644 /etc/systemd/system/notrecode-approved-command.socket /etc/systemd/system/notrecode-approved-command.service
  systemctl daemon-reload
  systemctl enable --now notrecode-approved-command.socket >/dev/null
  i=0
  while [ ! -S /run/notrecode-approved-command.sock ]; do
    i=$((i+1))
    if [ "$i" -gt 50 ]; then
      echo "socket did not appear"
      exit 1
    fi
    sleep 0.1
  done
  echo "socket: $(stat -c '%a %U %n' /run/notrecode-approved-command.sock)"

  cat > /tmp/proof-client.py <<'PY'
import base64, io, json, subprocess, sys

KEY = "/home/demo/approver.key"
CONNECT = "/usr/local/libexec/notrecode-approved-command"

def sign(data):
    p = subprocess.run(["/usr/bin/openssl", "dgst", "-sha256", "-sign", KEY], input=data, capture_output=True)
    if p.returncode != 0:
        raise SystemExit("openssl sign failed: " + p.stderr.decode(errors="replace"))
    return p.stdout

def finish(proc):
    try:
        rc = proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
        rc = proc.wait()
    try:
        proc.stdin.close()
    except Exception:
        pass
    err = proc.stderr.read()
    if err:
        print("connect stderr:", err.decode(errors="replace").strip())
    print("connect rc:", rc)
    return rc

unit = sys.argv[1]
mode = sys.argv[2]
reason = sys.argv[3]
proc = subprocess.Popen([CONNECT, "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
out = io.BufferedReader(proc.stdout)
req = {"v": 1, "op": "request", "kind": "systemctl-restart", "unit": unit, "reason": reason}
proc.stdin.write((json.dumps(req) + "\n").encode())
line = out.readline()
if not line:
    print("RESULT refused=no-answer started=False exit=None")
    finish(proc)
    raise SystemExit(1)
msg = json.loads(line)
refused = None
started = False
exit_code = None
if msg.get("op") == "refused":
    refused = msg.get("code")
    print("refused:", refused, "-", msg.get("message"))
else:
    if msg.get("op") != "pending":
        print("RESULT refused=unexpected-%s started=False exit=None" % msg.get("op"))
        finish(proc)
        raise SystemExit(1)
    request = base64.b64decode(msg["request"])
    if mode == "drop":
        # connect closes only its writing side; the helper must end the waiting
        # request as dropped and connect must keep reading until the socket ends.
        proc.stdin.close()
    else:
        if mode == "good":
            signed = request
        elif mode == "wrong":
            signed = request + b"x"
        else:
            raise SystemExit("unknown mode")
        approve = {"op": "approve", "signature": base64.b64encode(sign(signed)).decode()}
        proc.stdin.write((json.dumps(approve) + "\n").encode())
    while True:
        line = out.readline()
        if not line:
            break
        m = json.loads(line)
        if m.get("op") == "started":
            started = True
        elif m.get("op") == "output":
            print("output:", m.get("text"))
        elif m.get("op") == "exit":
            exit_code = m.get("code")
            break
        elif m.get("op") == "refused":
            refused = m.get("code")
            print("refused:", refused, "-", m.get("message"))
            break
finish(proc)
print("RESULT refused=%s started=%s exit=%s" % (refused, started, exit_code))
PY
  chmod 0644 /tmp/proof-client.py

  systemctl start demo.service
  PID_BEFORE=$(systemctl show -p MainPID --value demo.service)
  echo "demo pid before: $PID_BEFORE"
  test "$PID_BEFORE" -gt 0

  GOOD=$(/usr/sbin/runuser -u demo -- /usr/bin/python3 /tmp/proof-client.py demo.service good "proof good approval")
  printf '%s\n' "$GOOD" | sed 's/^/good: /'
  printf '%s\n' "$GOOD" | grep -q 'RESULT refused=None started=True exit=0'
  printf '%s\n' "$GOOD" | grep -q 'connect rc: 0'
  test "$(systemctl is-active notrecode-approved-command.service)" = "active"
  PID_AFTER_GOOD=$(systemctl show -p MainPID --value demo.service)
  echo "demo pid after good approval via connect: $PID_AFTER_GOOD"
  test "$PID_BEFORE" != "$PID_AFTER_GOOD"

  systemctl start barename.service envpath.service envname.service
  BARE_BEFORE=$(systemctl show -p MainPID --value barename.service)
  systemctl show -p ExecStartPre -p ExecStart barename.service | cut -c1-80
  BARE=$(/usr/sbin/runuser -u demo -- /usr/bin/python3 /tmp/proof-client.py barename.service good "proof program without its folder")
  printf '%s\n' "$BARE" | sed 's/^/bare-name: /'
  printf '%s\n' "$BARE" | grep -q 'RESULT refused=None started=True exit=0'
  test "$BARE_BEFORE" != "$(systemctl show -p MainPID --value barename.service)"
  echo "a unit naming its programs without their folder was restarted"

  SERVICES=$(/usr/sbin/runuser -u demo -- /usr/local/libexec/notrecode-approved-command services)
  printf 'services: %s\n' "$SERVICES"
  printf '%s\n' "$SERVICES" | grep -q '{"unit":"demo.service","ok":true}'
  printf '%s\n' "$SERVICES" | grep -q '{"unit":"barename.service","ok":true}'
  printf '%s\n' "$SERVICES" | grep -q '{"unit":"envpath.service","ok":true}'
  printf '%s\n' "$SERVICES" | grep -q '{"unit":"envname.service","ok":false,"code":"unit-unreadable","message":"[^"]*through env and the word after'
  if printf '%s\n' "$SERVICES" | grep -q 'notrecode-approved-command.service'; then
    echo "services listed the helper itself"
    exit 1
  fi

  DROP=$(/usr/sbin/runuser -u demo -- /usr/bin/python3 /tmp/proof-client.py demo.service drop "proof dropped client")
  printf '%s\n' "$DROP" | sed 's/^/dropped-client: /'
  printf '%s\n' "$DROP" | grep -q 'RESULT refused=dropped started=False exit=None'
  printf '%s\n' "$DROP" | grep -q 'connect rc: 0'
  PID_NOW=$(systemctl show -p MainPID --value demo.service)
  test "$PID_NOW" = "$PID_AFTER_GOOD"
  echo "a dropped connect client ended the waiting request as dropped, demo pid unchanged: $PID_NOW"

  echo "waiting 31s for the refusal pause to end"
  sleep 31

  OTHER=$(/usr/sbin/runuser -u demo -- /usr/bin/python3 /tmp/proof-client.py userprog.service good "proof user-owned program")
  printf '%s\n' "$OTHER" | sed 's/^/user-owned-program: /'
  printf '%s\n' "$OTHER" | grep -q 'RESULT refused=untrusted-path started=False exit=None'
  PID_NOW=$(systemctl show -p MainPID --value demo.service)
  test "$PID_NOW" = "$PID_AFTER_GOOD"
  echo "user-owned program refused, demo pid unchanged: $PID_NOW"

  echo "waiting 31s for the refusal pause to end"
  sleep 31

  TMPARG=$(/usr/sbin/runuser -u demo -- /usr/bin/python3 /tmp/proof-client.py tmparg.service good "proof /tmp script")
  printf '%s\n' "$TMPARG" | sed 's/^/tmp-argument: /'
  printf '%s\n' "$TMPARG" | grep -q 'RESULT refused=untrusted-path started=False exit=None'
  PID_NOW=$(systemctl show -p MainPID --value demo.service)
  test "$PID_NOW" = "$PID_AFTER_GOOD"
  echo "/bin/bash /tmp script refused as untrusted-path, demo pid unchanged: $PID_NOW"

  echo "waiting 31s for the refusal pause to end"
  sleep 31

  REL=$(/usr/sbin/runuser -u demo -- /usr/bin/python3 /tmp/proof-client.py relservice.service good "proof relative script")
  printf '%s\n' "$REL" | sed 's/^/relative-script: /'
  printf '%s\n' "$REL" | grep -q 'RESULT refused=untrusted-path started=False exit=None'
  PID_NOW=$(systemctl show -p MainPID --value demo.service)
  test "$PID_NOW" = "$PID_AFTER_GOOD"
  echo "relative script in user folder refused as untrusted-path, demo pid unchanged: $PID_NOW"

  echo "waiting 31s for the refusal pause to end"
  sleep 31

  WRONG=$(/usr/sbin/runuser -u demo -- /usr/bin/python3 /tmp/proof-client.py demo.service wrong "proof wrong signature")
  printf '%s\n' "$WRONG" | sed 's/^/wrong-signature: /'
  printf '%s\n' "$WRONG" | grep -q 'RESULT refused=bad-signature started=False exit=None'
  PID_AFTER_WRONG=$(systemctl show -p MainPID --value demo.service)
  echo "demo pid after wrong signature: $PID_AFTER_WRONG"
  test "$PID_AFTER_WRONG" = "$PID_AFTER_GOOD"
  echo "demo was not restarted by the wrong signature"

  systemctl stop demo.service barename.service envpath.service envname.service >/dev/null 2>&1 || true
  systemctl disable --now notrecode-approved-command.socket >/dev/null 2>&1 || true
  systemctl stop notrecode-approved-command.service >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/notrecode-approved-command.socket
  rm -f /etc/systemd/system/notrecode-approved-command.service
  rm -f /etc/systemd/system/sockets.target.wants/notrecode-approved-command.socket
  rm -rf /etc/notrecode-approved-command
  rm -f /run/notrecode-approved-command.sock
  systemctl daemon-reload
  systemctl reset-failed >/dev/null 2>&1 || true

  test ! -e /etc/notrecode-approved-command
  test ! -e /run/notrecode-approved-command.sock
  test ! -e /etc/systemd/system/notrecode-approved-command.socket
  test ! -e /etc/systemd/system/notrecode-approved-command.service
  test ! -L /etc/systemd/system/sockets.target.wants/notrecode-approved-command.socket
  if systemctl list-units --all --no-legend --no-pager | grep -q '^notrecode-approved-command'; then
    echo "leftover unit still loaded"
    exit 1
  fi
  for d in /proc/[0-9]*; do
    if [ -r "$d/cmdline" ]; then
      cmd=$(tr '\0' ' ' < "$d/cmdline" 2>/dev/null || true)
      case "$cmd" in
        *notrecode-approved-command*) echo "leftover process: $cmd"; exit 1;;
      esac
    fi
  done
  echo "clean: no helper files, socket, units or processes left"
  exit 0
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
SUFFIX=$$
WORK=$(mktemp -d /tmp/approved-command-proof.XXXXXX)
IMAGE="approved-command-test-image-$SUFFIX"
CONTAINER="approved-command-test-proof-$SUFFIX"

cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  docker rmi -f "$IMAGE" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

cat > "$WORK/Dockerfile" <<'DOCKERFILE'
FROM golang:1.24-bookworm AS build
WORKDIR /src
COPY . /src
RUN CGO_ENABLED=0 go build -trimpath -o /out/notrecode-approved-command .

FROM golang:1.24-bookworm
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends systemd dbus dbus-user-session python3 openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/notrecode-approved-command /usr/local/libexec/notrecode-approved-command
RUN chmod 0755 /usr/local/libexec/notrecode-approved-command \
 && useradd --create-home --uid 4242 --shell /bin/sh demo \
 && mkdir -p /opt/demo-other /opt/demo-folder /etc/systemd/system \
 && printf '#!/bin/sh\necho demo\n' > /opt/demo-other/prog.sh \
 && chown demo:demo /opt/demo-other/prog.sh \
 && chmod 0755 /opt/demo-other/prog.sh \
 && printf '#!/bin/sh\necho tmp demo\n' > /tmp/proof-tmp.sh \
 && chmod 0755 /tmp/proof-tmp.sh \
 && printf 'echo demo\n' > /opt/demo-folder/server.sh \
 && chown -R demo:demo /opt/demo-folder \
 && printf '[Unit]\nDescription=Demo service\n[Service]\nExecStart=/bin/sleep 300\n' > /etc/systemd/system/demo.service \
 && printf '[Unit]\nDescription=Bare name demo\n[Service]\nExecStartPre=-true\nExecStart=sleep 300\n' > /etc/systemd/system/barename.service \
 && printf '[Unit]\nDescription=Env demo\n[Service]\nExecStart=/usr/bin/env A=1 /bin/sleep 300\n' > /etc/systemd/system/envpath.service \
 && printf '[Unit]\nDescription=Env name demo\n[Service]\nExecStart=/usr/bin/env sleep 300\n' > /etc/systemd/system/envname.service \
 && printf '[Unit]\nDescription=User program demo\n[Service]\nExecStart=/opt/demo-other/prog.sh\n' > /etc/systemd/system/userprog.service \
 && printf '[Unit]\nDescription=Temp script demo\n[Service]\nExecStart=/bin/bash /tmp/proof-tmp.sh\n' > /etc/systemd/system/tmparg.service \
 && printf '[Unit]\nDescription=Relative script demo\n[Service]\nWorkingDirectory=/opt/demo-folder\nExecStart=/bin/bash server.sh\n' > /etc/systemd/system/relservice.service
COPY . /src
DOCKERFILE

echo "Proof: building throwaway image $IMAGE"
if ! docker build -t "$IMAGE" -f "$WORK/Dockerfile" "$SRC" >"$WORK/build.log" 2>&1; then
  echo "Image build failed:"
  cat "$WORK/build.log"
  exit 1
fi
echo "Proof: starting systemd container $CONTAINER (no host path mounted)"
docker run -d --privileged --name "$CONTAINER" "$IMAGE" /sbin/init >/dev/null
i=0
while :; do
  state=$(docker exec "$CONTAINER" systemctl is-system-running 2>/dev/null || true)
  case "$state" in
    running|degraded) break;;
  esac
  i=$((i+1))
  if [ "$i" -gt 150 ]; then
    echo "systemd did not become ready (state: $state)"
    exit 1
  fi
  sleep 0.2
done
docker exec "$CONTAINER" sh /src/test/container-proof.sh --inside
