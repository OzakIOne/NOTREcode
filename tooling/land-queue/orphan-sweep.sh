#!/usr/bin/env bash
# orphan-sweep.sh — the ONE rule for "a process a gate left behind" (rule 15). Two callers, one selection: the gate ends
# what it selects (`land-git.sh` sweep_gate_children) and the periodic check reports what it selects
# (`verification/src/checks/lander.ts`, `pnpm run verify:periodic --only lander/orphans`). A record of why: a landing step
# ends by fail_fast or a kill, runs no finalizer, and the servers its tests started are reparented to init and stay — seven
# `apps/web/src/dev.ts --port 0` processes under m1-perso's lander clone did that for days (2026-12-12).
#
# The rule: the process's parent is gone (ppid 1), its command line or cwd is under a lander root, and it is at least the
# gate budget old. Nothing else is touched, and nothing here signals a process: the gate signals what `orphan_pids`
# prints, the check only reports it.
#
# Sourced (land-git.sh): defines orphan_ps and orphan_lines, no side effects.
# Executed: orphan-sweep.sh --root PATH [--root PATH]... [--budget-seconds N] [--ps-file FILE] [--cwd-file FILE] [--pids]
#   default output: one `pid<TAB>ageSeconds<TAB>command` line per selected process, by pid.
#
# Paths come from the caller: this file names no machine, no home and no clone. A missing --root is a refusal, never an
# empty answer that reads as "clean".
set -uo pipefail

# The process table every rule below reads: full command lines (-ww), one row per process.
orphan_ps() { ps -A -ww -o pid=,ppid=,etime=,command= 2>/dev/null; }

# orphan_lines <budget-seconds> <root>...: the selection, over a `ps -A -ww -o pid=,ppid=,etime=,command=` dump on stdin.
# `age_seconds` reads every shape `etime` prints (`MM:SS`, `HH:MM:SS`, `DD-HH:MM:SS`); the budget is inclusive, so a
# process exactly at it counts. The cwd is read only for a candidate whose command line names no root, in ONE `lsof` for
# all of them (563 pid-1 processes on an idle Mac, 29 ms for the batch against ~50 ms each): a leftover started in the
# clone with no path in its argv (a bare `node --import vite`) is the case the command line misses.
# ORPHAN_SWEEP_CWD_FILE (--cwd-file) supplies a `pid<TAB>cwd` record instead, which is how the fixture tests prove the cwd
# rule without a live process tree. The roots reach awk through the environment, never a `-v` assignment: the gate runs
# with /usr/bin before any package manager, and macOS's BSD awk reads a multi-line `-v` value as a program string
# (`awk: newline in string` under Bash 3.2's non-login PATH), printing nothing while the gate reads that as clean.
orphan_lines() {
  local budget=$1
  shift
  local roots lsof
  roots=$(printf '%s\n' "$@")
  ORPHAN_SWEEP_ROOTS=$roots
  export ORPHAN_SWEEP_ROOTS
  # The cwd reader by absolute path: a gate's step runs with a PATH it set, and `lsof` lives in sbin on macOS.
  lsof=$(command -v lsof 2>/dev/null || true)
  [ -z "$lsof" ] && [ -x /usr/sbin/lsof ] && lsof=/usr/sbin/lsof
  awk -v budget="$budget" -v cwd_file="${ORPHAN_SWEEP_CWD_FILE:-}" -v lsof="${lsof:-}" '
    function age_seconds(etime,   days, parts, count) {
      days = 0
      if (index(etime, "-") > 0) { split(etime, parts, "-"); days = parts[1] + 0; etime = parts[2] }
      count = split(etime, parts, ":")
      if (count == 3) return days * 86400 + parts[1] * 3600 + parts[2] * 60 + parts[3]
      if (count == 2) return days * 86400 + parts[1] * 60 + parts[2]
      return days * 86400 + etime + 0
    }
    function under(path,   i) {
      for (i = 1; i <= nroots; i++) if (path == roots_of[i] || index(path, roots_of[i] "/") > 0) return 1
      return 0
    }
    # One lsof for every candidate: -Fp prints `p<pid>`, -Fn the cwd as `n<path>` right after it.
    function read_cwds(candidates,   line, pid, found) {
      if (lsof == "" || candidates == "") return
      cmd = lsof " -a -d cwd -p " candidates " -Fpn 2>/dev/null"
      pid = ""
      while ((cmd | getline line) > 0) {
        if (substr(line, 1, 1) == "p") { pid = substr(line, 2); found = 0 }
        else if (substr(line, 1, 1) == "n" && pid != "" && !found) { cwd[pid] = substr(line, 2); found = 1 }
      }
      close(cmd)
    }
    BEGIN {
      nroots = 0
      count = split(ENVIRON["ORPHAN_SWEEP_ROOTS"], roots_of, "\n")
      for (i = 1; i <= count; i++) { sub(/\/+$/, "", roots_of[i]); nroots++ }
      nrows = 0
    }
    # The cwd record is the first file, when a caller supplies one; the ps dump follows on stdin (`-`).
    cwd_file != "" && FILENAME == cwd_file { cwd[$1] = $2; next }
    {
      command = $0
      sub(/^[ \t]*[^ \t]+[ \t]+[^ \t]+[ \t]+[^ \t]+[ \t]+/, "", command)
      nrows++
      row_pid[nrows] = $1
      row_age[nrows] = age_seconds($3)
      row_ppid[nrows] = $2
      row_command[nrows] = command
    }
    END {
      candidates = ""
      for (i = 1; i <= nrows; i++) {
        if (row_ppid[i] != 1 || row_age[i] < budget) continue
        if (under(row_command[i])) { chosen[i] = 1; continue }
        if ((row_pid[i] in cwd) || cwd_file == "") candidates = candidates (candidates == "" ? "" : ",") row_pid[i]
      }
      read_cwds(candidates)
      for (i = 1; i <= nrows; i++) {
        if (chosen[i]) { printf "%s\t%d\t%s\n", row_pid[i], row_age[i], row_command[i]; continue }
        if (row_ppid[i] != 1 || row_age[i] < budget || !(row_pid[i] in cwd)) continue
        if (under(cwd[row_pid[i]])) printf "%s\t%d\t%s\n", row_pid[i], row_age[i], row_command[i]
      }
    }
  ' "${ORPHAN_SWEEP_CWD_FILE:-/dev/null}" - | sort -n -k1,1
  return 0
}

# orphan_pids <budget-seconds> <root>...: what the gate ends; a detached leader's pid is its group id, so a whole group
# goes with it and nothing else does.
orphan_pids() { orphan_lines "$@" | cut -f1; }

orphan_usage() {
  echo "orphan-sweep: usage: orphan-sweep.sh --root PATH [--root PATH]... [--budget-seconds N] [--ps-file FILE] [--pids]" >&2
  echo "  --root is the lander clone (or the gate worktree) a leftover has to name; there is no default." >&2
}

orphan_main() {
  local budget=3600 ps_file="" pids=0
  local roots=()
  while [ $# -gt 0 ]; do
    case $1 in
      --root)
        shift
        roots+=("${1:-}")
        ;;
      --budget-seconds)
        shift
        budget=${1:-}
        ;;
      --ps-file)
        shift
        ps_file=${1:-}
        ;;
      --cwd-file)
        shift
        ORPHAN_SWEEP_CWD_FILE=${1:-}
        export ORPHAN_SWEEP_CWD_FILE
        ;;
      --pids) pids=1 ;;
      -h | --help)
        orphan_usage
        return 0
        ;;
      *)
        echo "orphan-sweep: unknown argument $1" >&2
        orphan_usage
        return 2
        ;;
    esac
    shift
  done
  [ "${#roots[@]}" -gt 0 ] || {
    echo "orphan-sweep: --root is required (the lander clone or gate worktree a leftover has to name)" >&2
    orphan_usage
    return 2
  }
  case $budget in
    '' | *[!0-9]*)
      echo "orphan-sweep: --budget-seconds needs a whole number of seconds, got '$budget'" >&2
      return 2
      ;;
  esac
  if [ -n "$ps_file" ]; then
    [ -f "$ps_file" ] || {
      echo "orphan-sweep: --ps-file $ps_file does not exist" >&2
      return 2
    }
    if [ "$pids" = 1 ]; then orphan_pids "$budget" ${roots[@]+"${roots[@]}"} <"$ps_file"; else orphan_lines "$budget" ${roots[@]+"${roots[@]}"} <"$ps_file"; fi
  else
    if [ "$pids" = 1 ]; then orphan_ps | orphan_pids "$budget" ${roots[@]+"${roots[@]}"}; else orphan_ps | orphan_lines "$budget" ${roots[@]+"${roots[@]}"}; fi
  fi
}

if [ "${BASH_SOURCE[0]:-}" = "$0" ]; then
  orphan_main "$@"
  exit $?
fi
