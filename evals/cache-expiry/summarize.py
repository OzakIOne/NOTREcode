"""Aggregate the quality2 result files into one markdown table (scores, preferences, prompt shares).

usage: python3 summarize.py results/quality2-2026-12-08.json [more.json ...]
Merges the cases of every file, so a run split across chunks adds up. Prints no transcript text.
"""
import json
import statistics
import sys

cases, spent, judges = [], 0.0, []
for path in sys.argv[1:]:
    data = json.load(open(path))
    cases += data['cases']
    spent += (data.get('spent') or {}).get('usd', 0.0)
    for judge in (data.get('models') or {}).get('judges', []):
        if judge not in judges:
            judges.append(judge)

arms = ['full', 'compacted', 'pruned']
scored = [c for c in cases if all('unparsed' not in (c['judges'].get(j) or {}) for j in judges)]

print(f'cases {len(cases)} scored {len(scored)} judges {", ".join(judges)} spent ${spent:.3f}\n')
print('| judge | arm | mean | n | wrong facts |')
print('| --- | --- | ---: | ---: | ---: |')
for judge in judges:
    for arm in arms:
        rows = [c['judges'][judge][arm] for c in scored if arm in (c['judges'].get(judge) or {})]
        if not rows:
            continue
        mean = statistics.mean(r['score'] for r in rows)
        wrong = sum(r.get('wrong') or 0 for r in rows)
        print(f'| {judge} | {arm} | {mean:.2f} | {len(rows)} | {wrong} |')

print('\n| comparison | judge | wins | ties | losses | mean delta |')
print('| --- | --- | ---: | ---: | ---: | ---: |')
for better, worse in (('compacted', 'full'), ('pruned', 'full')):
    for judge in judges:
        pairs = [(c['judges'][judge][better]['score'], c['judges'][judge][worse]['score'])
                 for c in scored
                 if better in (c['judges'].get(judge) or {}) and worse in (c['judges'].get(judge) or {})]
        if not pairs:
            continue
        wins = sum(1 for a, b in pairs if a > b)
        ties = sum(1 for a, b in pairs if a == b)
        losses = sum(1 for a, b in pairs if a < b)
        delta = statistics.mean(a - b for a, b in pairs)
        print(f'| {better} vs {worse} | {judge} | {wins} | {ties} | {losses} | {delta:+.2f} |')

shares = [c['arms']['compacted']['prompt'] / c['arms']['full']['prompt'] for c in cases if c['arms']['full']['prompt']]
pruned = [(c['arms']['full']['prompt'] - c['arms']['pruned']['prompt']) / c['arms']['full']['prompt']
          for c in cases if 'pruned' in c['arms'] and c['arms']['full']['prompt']]
print(f'\nC′/C (compacted/full prompt): median {statistics.median(shares):.2f}, range {min(shares):.2f}–{max(shares):.2f}, n={len(shares)}')
if pruned:
    print(f'pruned share of the prompt: median {statistics.median(pruned):.2f}, range {min(pruned):.2f}–{max(pruned):.2f}, n={len(pruned)}')
cache = [(c['arms']['summary']['cached'], c['arms']['summary']['prompt']) for c in cases if c['arms']['summary']['prompt']]
print(f'summary cache read: median {100 * statistics.median(a / b for a, b in cache):.1f}%, n={len(cache)}')
gaps = sorted(c['gap_s'] for c in cases)
print(f'idle gaps: median {gaps[len(gaps) // 2] // 60} min, range {gaps[0] // 60}–{gaps[-1] // 60} min')
unparsed = sum(1 for c in cases if any('unparsed' in (c['judges'].get(j) or {}) for j in judges))
print(f'unparsed judge replies: {unparsed}')
