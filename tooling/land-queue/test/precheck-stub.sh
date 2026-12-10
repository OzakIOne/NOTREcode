#!/usr/bin/env bash
# precheck-stub.sh: precheck.sh gates a line on the first lander whose gate lock is free (cachyos first, so the live
# lander stays free), never pushes, passes the lander's verdict through, and says so when no lander is idle (2026-12-07).
set -u
PC=$(cd "$(dirname "$0")/.." && pwd)/precheck.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
pass=0 fail=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass + 1)); else echo "FAIL $1"; fail=$((fail + 1)); fi; }
mkdir -p "$T/bin"
# The fake fleet names hosts of the real fleet (cachyos-x8664-alex, m1-perso). On one of those machines precheck.sh's
# is_local() would run the lander here instead of through the fake ssh, so the stub answers with a name no host line uses.
cat >"$T/bin/hostname" <<'EOF'
#!/usr/bin/env bash
echo stub-precheck-host
EOF
chmod +x "$T/bin/hostname"
cat >"$T/bin/ssh" <<EOF
#!/usr/bin/env bash
host=""
for a in "\$@"; do case "\$a" in -*|*=*) ;; *) host=\$a; break ;; esac; done
cmd="\${*: -1}"
case "\$cmd" in
  *land-git.lock*) echo "\$host" >>"$T/probed"; [ -f "$T/busy-\$host" ] && echo busy || echo idle ;;
  *) echo "\$host" >>"$T/ran"; printf '%s\n' "\$cmd" >>"$T/cmds"
     case "\$cmd" in
       *green*) echo "precheck: fake"; echo "PRECHECK OK cafebabe"; echo "VERDICT agent-imp-green READY (git batch of 1) cafebabe gate 1m00s precheck=1" ;;
       *) echo "VERDICT agent-imp-red NOT_PUSHED agent-imp-red gate=lint first=nope gate 1m00s" ;;
     esac ;;
esac
EOF
chmod +x "$T/bin/ssh"
cat >"$T/landq.conf" <<EOF
fleet=$T
never=emi
host m1-perso,config=/c/m1.conf,cmd=bash /bin/land-git.sh
host cachyos-x8664-alex,config=/c/cachy.conf,cmd=bash /bin/land-git.sh
host emi,config=/c/emi.conf,cmd=bash /bin/land-git.sh
EOF
export PATH="$T/bin:$PATH" LANDQ_CONFIG=$T/landq.conf
run() { out=$(bash "$PC" "$@" 2>"$T/err"); rc=$?; }
reset() { rm -f "$T/probed" "$T/ran" "$T/cmds" "$T/busy-"*; }
reset; run green
check "a green line exits 0 with the precheck verdict" '[ "$rc" = 0 ] && echo "$out" | grep -qx "PRECHECK OK cafebabe"'
check "cachyos gates first, so the live lander stays free" '[ "$(cat "$T/ran")" = cachyos-x8664-alex ]'
check "the land command is a precheck with that host's config" 'grep -q "LAND_PRECHECK=1 LANDER_CONFIG=/c/cachy.conf bash /bin/land-git.sh green" "$T/cmds"'
reset; run red
check "a refused precheck exits 1 and passes the verdict through" '[ "$rc" = 1 ] && echo "$out" | grep -q "^VERDICT agent-imp-red NOT_PUSHED "'
reset; touch "$T/busy-cachyos-x8664-alex"; run green
check "a busy lander is skipped for the next idle one" '[ "$(cat "$T/ran")" = m1-perso ] && cat "$T/err" | grep -q "on m1-perso"'
reset; LANDQ_PRECHECK_HOST=m1-perso run green
check "LANDQ_PRECHECK_HOST forces one lander" '[ "$(cat "$T/ran")" = m1-perso ]'
reset; LANDQ_PRECHECK_HOST=emi run green
check "a never-land host cannot be forced" '[ "$rc" = 2 ] && cat "$T/err" | grep -q "not a lander"'
reset; touch "$T/busy-m1-perso" "$T/busy-cachyos-x8664-alex"; run green
check "no idle lander: exit 2 naming landq.sh status" '[ "$rc" = 2 ] && cat "$T/err" | grep -q "landq.sh status"'
check "emi is never probed" '! grep -qx emi "$T/probed"'
reset; LANDQ_CONFIG=$T/absent.conf run green
check "no config: exit 2 naming setup-lander.sh" '[ "$rc" = 2 ] && cat "$T/err" | grep -q "setup-lander.sh"'
reset; run
check "no branch: exit 2 naming the argument" '[ "$rc" = 2 ] && cat "$T/err" | grep -q "precheck.sh <branch>"'
[ "${STUB_DEBUG:-0}" = 1 ] && { echo "--- out"; echo "$out"; echo "--- err"; cat "$T/err"; }
echo "pass=$pass fail=$fail"
[ "$fail" = 0 ]
