#!/usr/bin/env bash
# One pass: processes of this user whose args or cwd sit in ~/fleet/wt/<name>/ while no tmux session <name> is live, and
# scratch `mao serve :<port>` servers orphaned longer than SWEEP_MIN seconds.
#
# A persistent installation is never reaped (2026-12-07: this pass killed mao-live on :7351 at 13:29, one hour after a
# restart, because titleProcess retitles the live server to `mao serve :7351` and it matched). A `mao serve` is reaped
# only when its NOTRECODE_HOME sits under a scratch root: /tmp, $TMPDIR, a `.tmp/` folder or a `tmp-ci/` root
# (SWEEP_SCRATCH), so the decision is an allowlist; an absent or unknown home is kept. SWEEP_KEEP (default 7351) is the
# second guard: a persistent port is never reaped. SWEEP_DRY=1 prints the decision for the live process table and kills
# nothing; SWEEP_MIN=0 drops the age rule, for a proof run.
export PATH=$HOME/.nix-profile/bin:$PATH
SWEEP_MIN=${SWEEP_MIN:-3600}
SWEEP_KEEP=${SWEEP_KEEP:-7351}
SWEEP_SCRATCH=${SWEEP_SCRATCH:-'/tmp/* /private/tmp/* *.tmp/* */tmp-ci/*'}
DRY=${SWEEP_DRY:-0}
live=" $(tmux ls 2>/dev/null | cut -d: -f1 | tr '\n' ' ') "
W="$HOME/fleet/wt/"; W2="$HOME/wt/"  # emi/m1 still have the real worktrees at ~/wt during the move
kill_list=""
while read -r pid args; do
  [ "$pid" = "$$" ] && continue
  case "$args" in tmux*|*/tmux\ *|git\ *|*/git\ *|rm\ *|du\ *|find\ *|ssh\ *|bash\ -c\ *worktree*) continue;; esac
  n=""
  case "$args" in *"$W"*) n=${args#*"$W"}; n=${n%%/*}; n=${n%% *};; *"$W2"*) n=${args#*"$W2"}; n=${n%%/*}; n=${n%% *};; esac
  if [ -z "$n" ]; then
    if [ -d /proc ]; then c=$(readlink "/proc/$pid/cwd" 2>/dev/null); else c=$(lsof -a -d cwd -p "$pid" -Fn 2>/dev/null | sed -n 's/^n//p'); fi
    case "$c" in "$W"*) n=${c#"$W"}; n=${n%%/*};; "$W2"*) n=${c#"$W2"}; n=${n%%/*};; esac
  fi
  [ -z "$n" ] || [ "$n" = _lander ] && continue
  case "$live" in *" $n "*) continue;; esac
  # A session that just started may not have its tmux session yet: leave anything whose log moved in the last 10 min.
  [ -n "$(find "$HOME/fleet/logs/$n.log" "$HOME/fleet/wt/$n" -maxdepth 0 -mmin -10 2>/dev/null)" ] && continue
  [ -e "$HOME/fleet/logs/$n.log" ] || continue
  kill_list="$kill_list $pid"
done < <(ps -o pid=,args= -u "$(id -u)")
# No early exit: the scratch-server pass below must run even when no worktree orphan was found.
if [ "$DRY" = 1 ] && [ -n "${kill_list// /}" ]; then
  echo "WOULD SWEEP worktrees:$kill_list"
elif [ -n "${kill_list// /}" ]; then
  kill $kill_list 2>/dev/null; sleep 3; kill -9 $kill_list 2>/dev/null
  echo "$(date +%T) swept $(echo $kill_list | wc -w) orphan processes" >> "$HOME/fleet/logs/vibe-cleanup.log"
fi

# The NOTRECODE_HOME a process runs with: /proc on Linux, `ps eww` on macOS (empty when neither can say).
env_home() {
  local home=""
  [ -r "/proc/$1/environ" ] && home=$(tr '\0' '\n' <"/proc/$1/environ" 2>/dev/null | sed -n 's/^NOTRECODE_HOME=//p' | head -1)
  [ -z "$home" ] && home=$(ps eww -o command= -p "$1" 2>/dev/null | tr ' ' '\n' | sed -n 's/^NOTRECODE_HOME=//p' | head -1)
  printf '%s' "$home"
}
scratch_home() { # 0 when $1 sits under a scratch root, the only homes whose servers may be reaped
  local home=$1 pat
  [ -n "$home" ] || return 1
  for pat in $SWEEP_SCRATCH; do case "$home" in $pat) return 0 ;; esac; done
  return 1
}
etime_seconds() { # etime_seconds [[dd-]hh:]mm:ss
  local e=$1 d=0 h=0 m s
  case "$e" in *-*) d=${e%%-*}; e=${e#*-};; esac
  IFS=: read -r a b c <<<"$e"
  if [ -n "${c:-}" ]; then h=$a; m=$b; s=$c; else m=$a; s=$b; fi
  echo $((10#${d:-0} * 86400 + 10#${h:-0} * 3600 + 10#${m:-0} * 60 + 10#${s:-0}))
}
reapers=" 1 $(pgrep -x systemd 2>/dev/null | tr '\n' ' ')"
reap_list=""
while read -r pid ppid etime port; do
  [ "$(etime_seconds "$etime")" -ge "$SWEEP_MIN" ] || continue
  case " $SWEEP_KEEP " in
    *" ${port#:} "*) kind=KEEP; reason="port guard";;
    *)
      home=$(env_home "$pid")
      if scratch_home "$home"; then kind=REAP; reason="home ${home}"
      else kind=KEEP; reason="home ${home:-unknown}"; fi ;;
  esac
  if [ "$DRY" = 1 ]; then echo "$kind pid $pid port $port $reason"; continue; fi
  [ "$kind" = REAP ] && reap_list="$reap_list $pid"
done < <(ps -Ao pid=,ppid=,etime=,command= | awk -v r="$reapers" 'index(r, " " $2 " ") && $4=="mao" && $5=="serve" && $6 ~ /^:[0-9]+$/ {print $1, $2, $3, $6}')
if [ -n "${reap_list// /}" ]; then
  kill $reap_list 2>/dev/null; sleep 3; kill -9 $reap_list 2>/dev/null
  echo "$(date +%T) stopped $(echo $reap_list | wc -w) orphaned scratch servers:$reap_list" >> "$HOME/fleet/logs/vibe-cleanup.log"
fi
true
