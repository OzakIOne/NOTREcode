"""usage: python3 simulate.py gaps.csv [summary_output_tokens=6000] [kept_share=0.12]

Replay the real idle events under each policy and price profile. Units: input-token equivalents (uncached input = 1)."""
import csv, sys, math
S_OUT = float(sys.argv[2]) if len(sys.argv) > 2 else 6000   # summary output tokens
KEEP = float(sys.argv[3]) if len(sys.argv) > 3 else 0.12     # C' / C after a compaction
rows = list(csv.DictReader(open(sys.argv[1])))
for r in rows:
    for k in ('gap_s', 'prev_prompt', 'prompt', 'cache_read', 'output', 'sub'):
        r[k] = float(r[k] or 0)
# name: (lifetime_s, read, write, output, extended_lifetime_s, extended_write)
P = {
    'anthropic-api-5m': (300, 0.1, 1.25, 5, 3600, 2.0),
    'observed-30m (claude cli / gpt-5.6 30m)': (1800, 0.1, 1.25, 5, 43200, 2.5),
    'deepseek-flash direct (disk, ~hours)': (6 * 3600, 0.02, 1.0, 4, None, None),
    'deepseek-flash via gateway (observed 30m)': (1800, 0.02, 1.0, 4, None, None),
}
def events(sub):
    out = []
    for r in rows:
        if r['sub'] != sub or r['prev_prompt'] < 1: continue
        if r['gap_s'] >= 60: out.append((r['gap_s'], r['prev_prompt'], True))
        elif r['gap_s'] < 0 and -r['gap_s'] >= 60: out.append((-r['gap_s'], r['prev_prompt'], False))
    return out
def written(sub):
    return sum(max(0, r['prompt'] - r['cache_read']) for r in rows if r['sub'] == sub and r['gap_s'] >= 0)
def base(sub, p):
    L, rd, w, o, *_ = p
    return sum((r['prompt'] - r['cache_read']) * w + r['cache_read'] * rd + r['output'] * o for r in rows if r['sub'] == sub and r['gap_s'] >= 0)
counts = {}
def policies(ev, p, W):
    L, rd, w, o, Lx, wx = p
    res = {}; counts.clear()
    res['a nothing'] = sum(C * (w - rd) for T, C, ret in ev if ret and T > L)
    for D in (1800, 3600, 4 * 3600):
        tot = 0
        for T, C, ret in ev:
            step = 0.9 * L; n = 0; last = 0
            while (n + 1) * step < min(T, D): n += 1; last = n * step
            tot += n * C * rd
            if ret and T > last + L: tot += C * (w - rd)
        res[f'b warm ≤{D//60}m'] = tot
    lead = min(180, 0.1 * L)
    for minC in (0, 100_000, 300_000):
        tot = 0
        for T, C, ret in ev:
            if T > L: lost = ret
            if T <= L - lead or C < minC:
                if ret and T > L: tot += C * (w - rd)
                continue
            tot += C * rd + S_OUT * o
            if ret: tot += max(20_000, KEEP * C) * w - C * rd
        res[f'c compact@L-{int(lead/60)}m C≥{minC//1000}k'] = tot
        counts[f'c compact@L-{int(lead/60)}m C≥{minC//1000}k'] = sum(1 for T, C, ret in ev if T > L - lead and C >= minC)
    for Wm in (1200, 1800):
        if Wm <= L: continue
        tot = 0; n_c = 0
        for T, C, ret in ev:
            step = 0.9 * L; n = 0
            while (n + 1) * step < min(T, Wm): n += 1
            tot += n * C * rd
            if T <= Wm:
                if ret and T > n * step + L: tot += C * (w - rd)
                continue
            if C < 100_000:
                if ret: tot += C * (w - rd)
                continue
            n_c += 1; tot += C * rd + S_OUT * o
            if ret: tot += max(20_000, KEEP * C) * w - C * rd
        res[f'e warm≤{Wm//60}m then compact'] = tot
        counts[f'e warm≤{Wm//60}m then compact'] = n_c
    if Lx:
        res['d extended TTL'] = W * (wx - w) + sum(C * ((wx if T > Lx else rd) - rd) for T, C, ret in ev if ret and T > L)
    return res
for sub in (0, 1):
    ev = events(sub); W = written(sub)
    print(f"\n=== {'subagent' if sub else 'root'} threads: {len(ev)} idle events (>=60s), {sum(e[2] for e in ev)} returned")
    for name, p in P.items():
        b = base(sub, p); res = policies(ev, p, W)
        a = res['a nothing']
        print(f"  {name}: window spend {b/1e6:,.0f}M eq; policy extra cost vs perfect cache (M eq, % of spend):")
        for k, v in sorted(res.items(), key=lambda kv: kv[1]):
            print(f"     {k:28s} {v/1e6:9.1f}M  {100*v/b:5.1f}%   {'(baseline)' if k=='a nothing' else f'{100*(v-a)/b:+.1f}% vs nothing'}  {('compactions=' + str(counts[k])) if k in counts else ''}")
