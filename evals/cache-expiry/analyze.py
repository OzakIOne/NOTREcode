"""Cache retention by idle gap and provider, idle-gap sizes and return rates. usage: python3 analyze.py gaps.csv"""
import csv, collections, statistics, sys
rows = list(csv.DictReader(open(sys.argv[1])))
for r in rows:
    for k in ('gap_s', 'prev_prompt', 'prompt', 'cache_read', 'cache_write', 'output'):
        r[k] = float(r[k] or 0)
fam = lambda p: p.split('_')[0].split('-')[0] if p else '?'
gaps = [r for r in rows if r['gap_s'] >= 0]
trail = [r for r in rows if r['gap_s'] < 0]
print('requests', len(gaps), 'sessions', len(trail))
print('by provider family/model (requests):')
c = collections.Counter((fam(r['provider']), r['model']) for r in gaps)
for k, v in c.most_common(12): print('  ', k, v)
B = [(0, 60), (60, 240), (240, 330), (330, 600), (600, 1800), (1800, 3600), (3600, 7200), (7200, 21600), (21600, 86400), (86400, 1e12)]
lab = lambda b: f"{int(b[0]/60)}-{'inf' if b[1] > 1e9 else int(b[1]/60)}m"
print('\nretention: median cache-hit share of the previous prompt, prev_prompt>=20k, by family x gap bucket (n)')
fams = [f for f, _ in collections.Counter(fam(r['provider']) for r in gaps).most_common(6)]
print('bucket'.ljust(10), *[f.ljust(16) for f in fams])
for b in B:
    cells = []
    for f in fams:
        xs = [min(1, r['cache_read'] / r['prev_prompt']) for r in gaps if fam(r['provider']) == f and b[0] <= r['gap_s'] < b[1] and r['prev_prompt'] >= 20000]
        cells.append((f"{statistics.median(xs):.2f} ({len(xs)})" if xs else '-').ljust(16))
    print(lab(b).ljust(10), *cells)
print('\nidle gaps (>=60s) by bucket: count, median prompt, p90 prompt, total prompt Mtok')
for b in B[1:]:
    xs = sorted(r['prompt'] for r in gaps if b[0] <= r['gap_s'] < b[1])
    if xs: print(' ', lab(b).ljust(10), len(xs), int(statistics.median(xs)), int(xs[int(.9 * len(xs))]), round(sum(xs) / 1e6, 1))
big = [r for r in gaps if r['gap_s'] >= 60 and r['prev_prompt'] >= 300000]
print('\nidle gaps >=60s with prev_prompt>=300k:', len(big))
for b in B[1:]:
    print('  ', lab(b), sum(1 for r in big if b[0] <= r['gap_s'] < b[1]))
# Return hazard: of threads idle >= t, share that come back (within the window)
print('\nP(return | idle reached t)   [trailing idle counts as not-yet-returned]')
idle_events = [r['gap_s'] for r in gaps if r['gap_s'] >= 60] + [-r['gap_s'] for r in trail]
returned = [r['gap_s'] for r in gaps if r['gap_s'] >= 60]
for t in (240, 270, 1620, 1800, 3300, 3600, 7200, 21600):
    reached = sum(1 for x in idle_events if x >= t); ret = sum(1 for x in returned if x >= t)
    print(f'   t={t/60:.1f}m reached={reached} returned={ret} p={ret/max(1,reached):.2f}')

# --- fine buckets, root vs subagent ---
rows = list(csv.DictReader(open(sys.argv[1])))
for r in rows:
    for k in ('gap_s', 'prev_prompt', 'prompt', 'cache_read', 'cache_write', 'output', 'sub', 'after_user'):
        r[k] = float(r[k] or 0)
fam = lambda p: p.split('_')[0].split('-')[0] if p else '?'
gaps = [r for r in rows if r['gap_s'] >= 0]
trail = [r for r in rows if r['gap_s'] < 0]
print('sessions root/sub:', sum(1 for r in trail if not r['sub']), sum(1 for r in trail if r['sub']))
B = [(600, 1200), (1200, 1500), (1500, 1800), (1800, 2100), (2100, 2400), (2400, 3000), (3000, 3600), (3600, 7200)]
print('\nretention fine: median hit share (n), prev>=20k')
fams = ['claude', 'opencode', 'codex', 'mistral']
for b in B:
    cells = []
    for f in fams:
        xs = [min(1, r['cache_read'] / r['prev_prompt']) for r in gaps if fam(r['provider']) == f and b[0] <= r['gap_s'] < b[1] and r['prev_prompt'] >= 20000]
        cells.append((f"{statistics.median(xs):.2f}/{sum(x>.5 for x in xs)}of{len(xs)}" if xs else '-').ljust(16))
    print(f"{b[0]//60}-{b[1]//60}m".ljust(9), *cells)
for kind, flag in (('root', 0), ('sub', 1)):
    g = [r for r in gaps if r['sub'] == flag]; t = [r for r in trail if r['sub'] == flag]
    ev = [r['gap_s'] for r in g if r['gap_s'] >= 60] + [-r['gap_s'] for r in t if -r['gap_s'] >= 60]
    ret = [r['gap_s'] for r in g if r['gap_s'] >= 60]
    print(f'\n{kind}: requests {len(g)}, idle>=60s gaps {len(ret)}, trailing {len(t)}')
    for th in (270, 1620, 3300):
        reached = sum(1 for x in ev if x >= th); rr = sum(1 for x in ret if x >= th)
        print(f'   P(return|idle>={th/60:.1f}m)={rr}/{reached}={rr/max(1,reached):.2f}')
    xs = sorted(r['prev_prompt'] for r in g if r['gap_s'] >= 1800)
    if xs: print('   prompt at gaps>=30m: median', int(statistics.median(xs)), 'p90', int(xs[int(.9*len(xs))]))
    xs = sorted(r['prev_prompt'] for r in t)
    print('   final prompt of sessions: median', int(statistics.median(xs)), 'p90', int(xs[int(.9*len(xs))]), 'share>=300k', round(sum(x>=300000 for x in xs)/len(xs),2))
    hum = [r for r in g if r['gap_s'] >= 60]
    print('   idle>=60s gaps preceded by a user message:', round(sum(r['after_user'] for r in hum)/max(1,len(hum)),2))
