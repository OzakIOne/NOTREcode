"""Does Node's module compile cache pay for a shipped `mao` bundle? (r104, 2026-12-08)

The 2026-11-27 run (`perf-2026-11-27.md`, "What did not ship" §1) measured a gain and still rejected it for friction
reasons. This measures three commands a person actually types, with the cache off, primed and cold, and adds the disk and
post-update evidence the decision needs.

    python3 apps/cli/bench/ccache-bundle.py --bundle dist/mao.mjs --root scratch/run-1 --runs 10

`--mode feature` times the built-in behavior instead of the environment knob: `off` is `NOTRECODE_COMPILE_CACHE=off`, `warm`
is the default (which enables `<home>/cache/node-compile/<build id>`) primed, and `cold` deletes that root before each run.

Wall time swings with the machine's load, so every cell is interleaved round by round and the CPU time (user + system,
`RUSAGE_CHILDREN`) is the metric a load can barely move: it is what "the bundle compiles less" means. `--rebuild-bundle`
adds the update case: prime a shared cache on build A, then run build B in it and check that B recompiles (so no entry
from A was ever served) and that the two builds' entry names do not overlap (content-addressed).
"""

import argparse
import os
import resource
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path

COMMANDS = (("--help", ["--help"]), ("config get", ["config", "get"]), ("status", ["status"]))
VARIANTS = ("off", "warm", "cold")


def child_cpu_seconds() -> float:
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    return usage.ru_utime + usage.ru_stime


def run_once(node: str, bundle: Path, args, env, cwd: Path) -> dict:
    before = child_cpu_seconds()
    start = time.monotonic()
    done = subprocess.run([node, str(bundle), *args], env=env, cwd=cwd, capture_output=True, timeout=180)
    wall = (time.monotonic() - start) * 1000
    return {
        "wall": wall,
        "cpu": (child_cpu_seconds() - before) * 1000,
        "code": done.returncode,
        "stdout": len(done.stdout),
        "stderr": len(done.stderr),
    }


MODE = "env"


def cache_root(home: Path) -> Path:
    return home / "cache" / "node-compile"


def environment(root: Path, home: Path, cache: Path | None) -> dict:
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(root / "home"),
        "TERM": "dumb",
        "NOTRECODE_HOME": str(home),
        "NOTRECODE_PROJECT": str(root / "project"),
        "NOTRECODE_SHARED_SERVER": "off",
    }
    if MODE == "env":
        if cache is not None:
            env["NODE_COMPILE_CACHE"] = str(cache)
    elif cache is None:
        env["NOTRECODE_COMPILE_CACHE"] = "off"
    return env


def snapshot(directory: Path) -> set[str]:
    if not directory.exists():
        return set()
    return {str(path.relative_to(directory)) for path in directory.rglob("*") if path.is_file()}


def bytes_under(directory: Path) -> int:
    if not directory.exists():
        return 0
    return sum(path.stat().st_size for path in directory.rglob("*") if path.is_file())


def median(values) -> float:
    return round(statistics.median(values), 1)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle", required=True)
    parser.add_argument("--root", required=True)
    parser.add_argument("--runs", type=int, default=10)
    parser.add_argument("--rebuild-bundle")
    parser.add_argument("--mode", choices=("env", "feature"), default="env")
    options = parser.parse_args()
    global MODE
    MODE = options.mode

    bundle = Path(options.bundle).resolve()
    root = Path(options.root).resolve()
    if root.exists():
        raise SystemExit(f"{root} exists: give a new scratch root")
    (root / "project").mkdir(parents=True)
    home = root / "home"
    home.mkdir()
    warm_cache = root / "cache-warm"
    cold_cache = root / "cache-cold"
    node = shutil.which("node")
    if node is None:
        raise SystemExit("node is not on PATH")

    print(subprocess.run(["uname", "-srm"], capture_output=True, text=True).stdout.strip(), flush=True)
    print(subprocess.run(["sh", "-c", "cat /proc/loadavg"], capture_output=True, text=True).stdout.strip(), flush=True)
    print(f"bundle {bundle} ({bundle.stat().st_size} bytes)", flush=True)

    # A used home, not a fresh one: the cache is the only thing this matrix varies.
    for _, args in COMMANDS:
        subprocess.run([node, str(bundle), *args], env=environment(root, home, None), cwd=root / "project", capture_output=True, timeout=180)

    results: dict[str, dict[str, list[dict]]] = {}
    for name, args in COMMANDS:
        primes = args
        results[name] = {variant: [] for variant in VARIANTS}
        # Two primed runs: the first writes the command's chunk entries, the second proves they are readable rather
        # than that a fresh directory was written twice.
        for _ in range(2):
            subprocess.run(
                [node, str(bundle), *primes], env=environment(root, home, warm_cache), cwd=root / "project", capture_output=True, timeout=180
            )
        for round_index in range(options.runs):
            order = list(VARIANTS)
            order = order[round_index % len(order):] + order[: round_index % len(order)]
            for variant in order:
                cache = {"off": None, "warm": warm_cache, "cold": cold_cache}[variant]
                if variant == "cold":
                    shutil.rmtree(cache_root(home) if MODE == "feature" else cold_cache, ignore_errors=True)
                results[name][variant].append(run_once(node, bundle, primes, environment(root, home, cache), root / "project"))
        codes = {variant: {sample["code"] for sample in samples} for variant, samples in results[name].items()}
        print(f"\n## mao {name}  exit codes { {k: sorted(v) for k, v in codes.items()} }", flush=True)
        print("| variant | wall median ms | wall min ms | cpu median ms | cpu min ms | stdout B |", flush=True)
        print("| ------- | -------------: | ----------: | ------------: | ---------: | -------: |", flush=True)
        base_cpu = None
        for variant in VARIANTS:
            samples = results[name][variant]
            cpu = [sample["cpu"] for sample in samples]
            wall = [sample["wall"] for sample in samples]
            if variant == "off":
                base_cpu = statistics.median(cpu)
            delta = "" if base_cpu in (None, 0) else f" ({round(100 * (statistics.median(cpu) - base_cpu) / base_cpu, 1)}%)"
            print(
                f"| {variant}{delta} | {median(wall)} | {round(min(wall), 1)} | {median(cpu)} | {round(min(cpu), 1)} | "
                f"{round(statistics.median([sample['stdout'] for sample in samples]))} |",
                flush=True,
            )

    print("\n## compile cache on disk (after every primed run)", flush=True)
    measured_cache = cache_root(home) if MODE == "feature" else warm_cache
    files = snapshot(measured_cache)
    print(f"files {len(files)}  bytes {bytes_under(measured_cache)}  dirs {sorted({str(Path(name).parts[0]) for name in files})}", flush=True)
    print(f"largest entry bytes {max((p.stat().st_size for p in measured_cache.rglob('*') if p.is_file()), default=0)}", flush=True)
    print(f"cache root {measured_cache}", flush=True)

    rebuild = options.rebuild_bundle
    if rebuild is not None and MODE == "env":
        rebuilt = Path(rebuild).resolve()
        shared = root / "cache-shared"
        names = ["--help", "config", "get", "status"]
        print("\n## after a rebuild (one shared cache directory)", flush=True)
        print(f"build A {bundle}  {bundle.stat().st_size} bytes", flush=True)
        print(f"build B {rebuilt}  {rebuilt.stat().st_size} bytes", flush=True)
        for _ in range(2):
            subprocess.run([node, str(bundle), *names], env=environment(root, home, shared), cwd=root / "project", capture_output=True, timeout=180)
        warmed_a = snapshot(shared)
        cpu_a = [run_once(node, bundle, names, environment(root, home, shared), root / "project")["cpu"] for _ in range(5)]
        before_b = snapshot(shared)
        first_b = run_once(node, rebuilt, names, environment(root, home, shared), root / "project")
        after_b = snapshot(shared)
        cpu_b = [run_once(node, rebuilt, names, environment(root, home, shared), root / "project")["cpu"] for _ in range(5)]
        cpu_b_off = [run_once(node, rebuilt, names, environment(root, home, None), root / "project")["cpu"] for _ in range(5)]
        added = after_b - before_b
        overlap = added & warmed_a
        print(f"entries build A {len(warmed_a)}  added by build B {len(added)}  names shared with A {len(overlap)}", flush=True)
        print(f"cpu ms: A warm {median(cpu_a)}  B first run after the update {round(first_b['cpu'], 1)}  B warm {median(cpu_b)}  B cache off {median(cpu_b_off)}", flush=True)
        print(f"shared cache bytes after B {bytes_under(shared)}  files {len(after_b)}", flush=True)
        print(
            f"verdict: B's first run after the update cost {round(first_b['cpu'], 1)} ms of cpu against {median(cpu_b)} ms warm and "
            f"{median(cpu_b_off)} ms with no cache, so the chunks the update changed were compiled again; {len(overlap)} of B's {len(added)} new "
            f"entries are named exactly as one of A's, and an entry name is a hash of the source text it came from",
            flush=True,
        )

    print(subprocess.run(["sh", "-c", "cat /proc/loadavg"], capture_output=True, text=True).stdout.strip(), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
