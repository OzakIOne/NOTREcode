---
readme: plugins/keep-awake/README.md
---

Keep a machine awake while NOTREcode works on it: one OS sleep inhibitor, held while a durable run, a fleet command or a test run is in flight here, released with the last one. On by default, and inert until work starts.

## Use cases

1. **A long agent turn on a laptop left alone**: the turn drives `runs.drive` here, so the machine stays awake until it ends and the display is left alone unless `keepDisplayAwake` asks for it.
2. **A test run sharded across fleet workers**: `tests.run` and the `fleet.run` commands it sends hold the assertion on the machine coordinating them, and the machine that runs a shard keeps working instead of sleeping mid-shard.
3. **A `notre serve` that resumes a parked run**: the run drives through the same operation, so the serving process holds one assertion for as long as that run is in flight, and releases it when the run parks or finishes.
4. **Finding out why a machine keeps sleeping**: `notre keep-awake status` says which tool is held (`caffeinate`, `systemd-inhibit`, `powershell`), which work holds it, on which run or worker, and since when.

## Key settings

1. `keep-awake.mode`: `auto` (default) holds only while watched work runs, so a one-shot `notre threads list` holds nothing; `on` holds for the whole process, on a Mac on AC power only; `off` never holds while the status still reports what runs.
2. `keep-awake.keepDisplayAwake`: also keep the display awake (macOS `-d`, Windows `ES_DISPLAY_REQUIRED`). Off by default.
3. `keep-awake.systemSleepOnAc`: macOS only: also prevent system sleep with `caffeinate -s`, which macOS applies on AC power. Off by default.
4. `keep-awake.watched`: the operation ids whose call means this machine is working, with the words the status shows. Default: `runs.drive`, `fleet.run`, `fleet.exec`, `tests.run`.
5. `keep-awake.commands`: the programs to run instead of the ones on PATH, by platform.
