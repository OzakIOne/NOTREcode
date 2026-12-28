# What both queues of a fleet host ask alike: the free-disk floor, who holds the space when it is reached, the free memory,
# how many workers run, whether the host is closed, and whether the gate that left a file still runs. Two programs read this file: the test queue (detached-main.ts sends it in front of
# host.sh) and the job runner (job-runner.sh, which finds it next to itself). Bash 3.2 (macOS) reads it. A folder names its
# thread in the first line of its `.owner` file.

# Does the process that wrote FILE with its number still run? One that started after the file was written only has the number
# again: a Mac that starts a thousand processes a second gives each number out about once a minute. `ps` has no start time
# that both systems print alike, so the age counts, and 5 s are left for the clocks.
writer_lives() { # FILE PID
  case ${2:-} in '' | *[!0-9]*) return 1;; esac
  kill -0 "$2" 2>/dev/null && ps -o etime= -p "$2" | perl -e '
    my @s = stat $ARGV[0]; my ($days, @t) = (<STDIN> // "") =~ /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/;
    exit 1 if !@s || !@t; $_ //= 0 for $days, @t;
    exit(($days * 86400 + $t[0] * 3600 + $t[1] * 60 + $t[2]) + 5 < time - $s[9])' "$1"
}
# The processes that have NAME=VALUE in their environment, whoever their parent is and whatever session they are in: a
# typecheck starts one of its own, so the end of a run's process group does not reach it (cachyos, 2026-12-24: one held 3 GB
# beside two landing gates after its job was cut). The caller must not have the variable exported itself.
marked() {
  if [ -d /proc/self ]; then grep -lzxF -- "$1" /proc/[0-9]*/environ 2>/dev/null | cut -d/ -f3
  else local all; all=$(ps -axEww -o pid=,command=); awk -v mark=" $1 " 'index($0 " ", mark) {print $1}' <<<"$all"; fi
}
end_marked() { # NAME=VALUE
  local left; left=$(marked "$1"); [ -n "$left" ] || return 0
  kill -TERM $left 2>/dev/null
  for _ in 1 2 3; do sleep 1; left=$(marked "$1"); [ -n "$left" ] || return 0; done
  kill -KILL $left 2>/dev/null; return 0
}
free_disk_mb() { df -Pm "$1" | awk 'NR==2{print $4}'; }
# Megabytes the kernel can hand out without swapping.
free_memory_mb() { # [PROC]
  if [ -r "${1:-/proc}/meminfo" ]; then awk '/^MemAvailable/{print int($2/1024)}' "${1:-/proc}/meminfo"
  else vm_stat | awk '/page size/{p=$8} /Pages (free|inactive|speculative|purgeable)/{gsub("\\.","",$NF); s+=$NF} END{print int(s*p/1048576)}'; fi
}
cores() { nproc 2>/dev/null || sysctl -n hw.ncpu; }
# What a job counts as that does not say how many workers it takes: its share of the cores when every place of the job runner is
# taken, three of them and two on a Mac.
full_place() { local places=3; [ "$(uname)" != Darwin ] || places=2; echo $(( $(cores) / places )); }
# The line `workers N` in QUEUE/host-limits: the most workers that runs and jobs have together. Nothing without the line;
# anything but a whole number from 1 reads as 1. Whoever starts work holds QUEUE/workers.lock (flock) from its count until its
# own folder says how many workers it takes and that it runs, so two programs never give the last place away twice.
worker_limit() { # QUEUE
  local name value limit=''
  while read -r name value || [ -n "$name" ]; do [ "$name" != workers ] || limit=${value:--}; done 2>/dev/null <"$1/host-limits"
  case $limit in '') ;; 0* | *[!0-9]*) echo 1;; *) echo "$limit";; esac
}
# Another word after every start of the machine.
boot_id() { # [FILE]
  local id=''; { read -r id <"${1:-/proc/sys/kernel/random/boot_id}"; } 2>/dev/null
  if [ -n "$id" ]; then echo "$id"; else sysctl -n kern.bootsessionuuid 2>/dev/null; fi
}
# Is the host closed, so that nothing starts on it? Prints why, or fails on an open one. Three kinds of lines in QUEUE/host-limits close
# it, each by itself, and a line nobody can read closes it too:
#   boot ID             the start of the machine it was opened for. After a restart the ids differ until somebody writes the new
#                       one. A restart takes a hold (a process) along, not this.
#   hours HH:MM HH:MM   it is open from the first time to the second, by its own clock, also past midnight.
#   free-disk MB PATH   the disk of PATH keeps that much free. For one that no run writes to directly, as the Windows disk under WSL.
#   quiet FILE MINUTES  a PC someone plays on: see quiet_closed.
closed_by() { # QUEUE [BOOT_FILE]
  local name value why
  while read -r name value || [ -n "$name" ]; do
    why=
    case $name in
      boot) [ "${value:--}" = "$(boot_id "${2:-}")" ] || why="it restarted at $(started_at), and nobody has opened it since";;
      hours) why=$(outside_hours "$value");;
      free-disk) why=$(short_disk "$value");;
      quiet) why=$(quiet_closed "$value");;
    esac
    [ -z "$why" ] || { echo "$why"; return 0; }
  done 2>/dev/null <"$1/host-limits"
  return 1
}
# Whether someone plays on this PC: `yes SINCE`, `no SINCE` (whole seconds, since when that holds) or `unknown`. play-watch.sh
# writes FILE every 30 s, so one that is missing, unreadable or older than NOTRECODE_PLAY_STALE_SECONDS (120) says nothing.
play_answer() { # FILE
  local age word= since= rest=
  age=$(perl -e 'my @s = stat $ARGV[0] or exit 1; print time - $s[9]' "$1" 2>/dev/null)
  { read -r word since rest; } 2>/dev/null <"$1"
  case $age in '' | *[!0-9]*) word=;; *) [ "$age" -lt "${NOTRECODE_PLAY_STALE_SECONDS:-120}" ] || word=;; esac
  case $since in '' | *[!0-9]*) word=;; *) [ -z "$rest" ] && [ "$since" -le "$(date +%s)" ] || word=;; esac
  case $word in yes | no) echo "$word $since";; *) echo unknown;; esac
}
# The line `quiet`: open only after MINUTES minutes of `no`. Unknown closes it as playing does.
quiet_closed() { # "FILE MINUTES"
  local file=${1% *} minutes=${1##* } word since
  case $file in /*) ;; *) minutes=;; esac
  case $minutes in '' | 0* | *[!0-9]*) echo "its line \"quiet $1\" is not of the form \"quiet /path/to/playing 15\""; return;; esac
  read -r word since <<<"$(play_answer "$file")"
  case $word in
    yes) echo "it is in use";;
    no) [ $(($(date +%s) - since)) -ge $((minutes * 60)) ] ||
      echo "it was in use a short time ago, and opens after $minutes quiet minutes";;
    *) echo "nobody can tell whether it is in use";;
  esac
}
# Whether a run or a job that began at START (whole seconds) was limited: play-watch.sh touched QUEUE/slowed while it ran, so
# it had one processor thread. A missing file says no.
was_limited() { # QUEUE START
  perl -e 'my @s = stat "$ARGV[0]/slowed" or exit 1; exit($s[9] >= $ARGV[1] ? 0 : 1)' "$1" "$2"
}
started_at() {
  ps -o etime= -p 1 | perl -MPOSIX=strftime -e '
    my ($days, @t) = (<STDIN> // "") =~ /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/; $_ //= 0 for $days, @t[0 .. 2];
    print strftime("%Y-%m-%d %H:%M", localtime(time - ($days * 86400 + $t[0] * 3600 + $t[1] * 60 + $t[2]))), "\n"'
}
outside_hours() { # "HH:MM HH:MM"
  local from to now
  case $1 in [0-2][0-9]:[0-5][0-9]\ [0-2][0-9]:[0-5][0-9]) ;; *) echo "its line \"hours $1\" is not of the form \"hours 08:00 20:00\""; return;; esac
  from=${1% *} to=${1#* } now=$(date +%H:%M)
  if [[ $from < $to ]]; then [[ $now < $from || ! $now < $to ]] || return 0
  else [[ $now < $from && ! $now < $to ]] || return 0; fi
  echo "its hours are $from to $to"
}
# A disk that does not answer within 5 s is one nobody can read.
short_disk() { # "MB PATH"
  local floor=${1%% *} path=${1#* } free
  case $floor in '' | 0* | *[!0-9]*) path=;; esac
  case $path in /*) ;; *) echo "its line \"free-disk $1\" is not of the form \"free-disk 20480 /mnt/c\""; return;; esac
  free=$(perl -e 'alarm 5; exec @ARGV' df -Pm "$path" | awk 'NR==2{print $4}')
  case $free in '' | *[!0-9]*) echo "the free space of $path cannot be read";;
    *) [ "$free" -ge "$floor" ] || echo "$path has $free MB free of the $floor MB it must keep";; esac
}
# The workers in use on this host, or only those started in the last SECONDS (0 is all): of the runs in QUEUE/runs, of the jobs in
# JOBS, and of anything else that left a file in QUEUE/other-workers, named by its pid, with its number of workers in it. What
# does not say its number is a full place (a run: one worker), and what no longer runs is nothing. A caller that knows which
# runs go on names them in RUNS, since a host keeps thousands of ended ones. A landing gate is not counted.
taken_workers() { # QUEUE JOBS [SECONDS] [RUNS]
  perl -e '
    my ($queue, $jobs, $place, $young, $known) = @ARGV; my ($now, $sum, @found, %age) = (time, 0);
    my $line = sub { open my $f, "<", $_[0] or return ""; my $l = <$f> // ""; $l =~ s/\s+$//; $l };
    my $names = sub { opendir my $d, $_[0] or return; grep { !/^\./ } readdir $d };
    my @runs = defined $known ? split " ", $known : $names->("$queue/runs");
    for (["$queue/runs", 1, @runs], [$jobs, $place, $names->($jobs)]) {
      my ($at, $unsaid, @names) = @$_;
      for my $dir (map { "$at/$_" } @names) {
        next if $line->("$dir/state") ne "running" || -e "$dir/rc";
        push @found, ["$dir/pid", $line->("$dir/pid"), $line->("$dir/workers"), $unsaid, $line->("$dir/start") || $now];
      }
    }
    for my $pid ($names->("$queue/other-workers")) {
      my $file = "$queue/other-workers/$pid"; push @found, [$file, $pid, $line->($file), $place, (stat $file)[9] || $now];
    }
    @found = grep { $_->[1] =~ /^\d+$/ && (!$young || $now - $_->[4] < $young) } @found;
    # One `ps` for all of them, with the rule of writer_lives.
    if (my $pids = join ",", map { $_->[1] } @found) {
      for (split /\n/, qx(ps -o pid=,etime= -p $pids)) {
        /^\s*(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/ and $age{$1} = (($2 // 0) * 24 + ($3 // 0)) * 3600 + $4 * 60 + $5;
      }
    }
    for (@found) {
      my ($file, $pid, $said, $unsaid) = @$_; my $wrote = (stat $file)[9];
      next if !$wrote || !defined $age{$pid} || $age{$pid} + 5 < $now - $wrote;
      $sum += $said =~ /^[1-9]\d*$/ ? $said : $unsaid;
    }
    print "$sum\n"' "$1" "$2" "$(full_place)" "${3:-0}" ${4+"$4"}
}
# Short of memory, the kernel ends the program with the highest score. A user's desktop and services have 200 and what ssh
# starts has 0, so on 2026-12-24 a gate and three runs took cachyos' memory and the kernel ended the desktop. A run and a job
# say this score of themselves, a landing gate 500 (land-git.sh, land-shard/host-slice.ts): runs go first, then a gate.
run_kill_score=800

# What deleting each folder would give back, the largest first: a file with a second name elsewhere (a package from the pnpm
# store) gives nothing. It counts for at most 8 s, the newest folder first, and one answer serves two minutes of refusals.
disk_holders() {
  local scratch=$HOME/fleet/scratch kept=${XDG_CACHE_HOME:-$HOME/.cache}/notrecode/disk-holders
  mkdir -p -- "${kept%/*}"
  if [ -z "$(find "$kept" -mmin -2 2>/dev/null)" ]; then
    { ls -1dt "$scratch"/*/ "$scratch"/speed/*/ 2>/dev/null || :; } | grep -vxF "$scratch/speed/" |
      nice -n 19 perl -MFile::Find -e '
        my ($end, $left, @held) = (time + 8, 0);
        while (my $dir = <STDIN>) {
          chomp $dir; $dir =~ s{/$}{};
          if (time >= $end) { $left++; next }
          my $mb = 0;
          eval { find({ no_chdir => 1, wanted => sub {
            die "late\n" if time >= $end;
            my @s = lstat $_; $mb += $s[12] / 2048 if @s && (-d _ || $s[3] == 1);
          } }, $dir) };
          my $owner = ""; if (open my $f, "<", "$dir/.owner") { $owner = <$f> // ""; $owner =~ s/[^\w:.-]//g }
          push @held, [$mb, sprintf("  %s%d MB  %s  (%s)", $@ ? "at least " : "", $mb, $dir, $owner || "owner not recorded")];
        }
        my @first = sort { $b->[0] <=> $a->[0] } @held;
        print "$_->[1]\n" for grep { defined } @first[0 .. 5];
        print "  and $left older folders nobody counted\n" if $left;
      ' >"$kept.$$"
    mv -- "$kept.$$" "$kept"
  fi
  cat -- "$kept"
}

disk_refusal() { # FREE_MB FLOOR_MB
  echo "$1 MB of disk free, and nothing starts under $2 MB. What the largest folders hold:"
  disk_holders
  echo "Delete what is yours there, or ask the owner of a folder."
}
