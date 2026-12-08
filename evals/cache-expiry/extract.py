"""Idle gaps between model requests in DSH session logs, read-only: each log is copied next to OUT, decoded, deleted.

usage: python3 extract.py <zstd> <dsh-sessions-dir> <out.csv> [days=21]
One row per request: the gap since the previous request ended, the previous and current prompt tokens, cache reads and
writes; plus one row per session with a negative gap = how long it has been idle since its last request (now)."""
import json, os, shutil, subprocess, sys, csv, glob, time

ZSTD, root, OUT = sys.argv[1:4]
SINCE_DAYS = float(sys.argv[4]) if len(sys.argv) > 4 else 21
tmp = os.path.join(os.path.dirname(OUT), 'copy.zst')
cutoff = time.time() - SINCE_DAYS * 86400
files = [f for f in glob.glob(os.path.join(root, '*', '*', 'session.v4.jsonl.zstd')) if os.path.getmtime(f) >= cutoff]
w = csv.writer(open(OUT, 'w', newline=''))
w.writerow(['session', 'provider', 'model', 'gap_s', 'prev_prompt', 'prompt', 'cache_read', 'cache_write', 'output', 'after_user', 'sub'])
n = 0
for f in files:
    shutil.copyfile(f, tmp)
    p = subprocess.run([ZSTD, '-dc', tmp], capture_output=True)
    if p.returncode != 0:
        continue
    sid = os.path.basename(os.path.dirname(f))
    last_end = None; prev_prompt = None; last_src = {}; sub = int(b'"subagent/descriptor"' in p.stdout); start = None; user_since = False
    for line in p.stdout.splitlines():
        try:
            o = json.loads(line)
        except Exception:
            continue
        t = o.get('type'); ts = o.get('time')
        if t == 'user/message' or (t or '').startswith('user/'):
            user_since = True
        if t == 'step/start':
            start = ts
        elif t == 'assistant/message':
            u = o.get('usage') or (o.get('data') or {}).get('usage') or {}
            src = (o.get('data') or {}).get('message', {}).get('source', {}) or (o.get('data') or {}).get('source', {}) or {}
            if 'inputTokens' not in u:
                continue
            cr = u.get('cacheReadTokens', 0) or 0; cw = u.get('cacheWriteTokens', 0) or 0
            prompt = (u.get('inputTokens') or 0) + cr + cw
            if last_end is not None and start is not None:
                w.writerow([sid, src.get('provider', ''), src.get('model', ''), round((start - last_end) / 1000, 1), prev_prompt, prompt, cr, cw, u.get('outputTokens', 0), int(user_since), sub])
                n += 1
            last_end = ts; prev_prompt = prompt; start = None; user_since = False; last_src = src
    if last_end is not None:
        w.writerow([sid, last_src.get('provider',''), last_src.get('model',''), -round(time.time() - last_end/1000, 1), prev_prompt, 0, 0, 0, 0, 0, sub])
os.remove(tmp)
print(len(files), 'sessions', n, 'gaps')
