"""Quality after a pre-expiry compaction, on real threads, with DeepSeek V4.1 Flash through OpenCode Go.

For each case (a thread cut where it went idle past the cache lifetime and the user came back):
  full     the whole transcript + the user's next message -> the agent's next move
  compact  the same transcript + maocode's summarizer instructions appended (same prefix, so it reads the cache)
  summary  the summary + the last KEEP user turns verbatim + the user's next message -> the agent's next move
  judge    both answers against what the agent really did next (its next assistant messages) -> 1-5 each

Writes only scores and token counts to results/ (no transcript text: the threads are private).
Answers and summaries go to --scratch for inspection.
"""
import argparse, json, os, shutil, subprocess, sys, time

API = 'https://opencode.ai/inference/go/v1/chat/completions'
MODEL = 'deepseek-v4.1-flash'
SUMMARIZER = (
    'You summarize the earlier part of a conversation between a user and a coding agent so the agent can continue without it. '
    'Keep: the goal and constraints the user stated, decisions made, files and commands involved, what was done and verified, and open problems. '
    'Drop: chit-chat, repeated tool output, and anything already superseded. Write plain prose and short lists, no preamble.'
)
NEXT = ('The conversation above was paused for a while; the user is back. Their message follows. '
        'Answer with your next move only: a short numbered plan (at most 8 lines) naming the concrete files, commands, '
        'revisions and facts from the conversation you rely on. Do not call tools.\n\nUser: ')
JUDGE = ('You grade two candidate "next moves" of a coding agent resuming a paused thread. You see the user\'s message, '
         'what the agent REALLY did next (ground truth), and candidates A and B. For each candidate give a score 1-5: '
         '5 = same direction and correct concrete facts (paths, commands, ids) as the ground truth; 3 = right direction, '
         'some facts missing or vague; 1 = wrong direction or invented facts. Also count facts the candidate states '
         'that contradict the ground truth. Reply with JSON only: {"a":n,"b":n,"a_wrong":n,"b_wrong":n}.')


def post(key, session, messages, max_tokens, spent, cap):
    if spent['prompt'] > cap:
        sys.exit(f'stopped: spent {spent["prompt"]} prompt tokens, over the --cap-tokens {cap}')
    body = json.dumps({'model': MODEL, 'messages': messages, 'max_tokens': max_tokens, 'reasoning_effort': 'low'}).encode()
    # curl, not urllib: some Python builds ship without a CA bundle. The key goes through a header file on stdin.
    body_file = os.path.join(args.scratch, 'request.json')
    with open(body_file, 'wb') as f:
        f.write(body)
    for attempt in range(4):
        p = subprocess.run(['curl', '-sS', '--max-time', '900', API, '-H', '@-', '-H', 'Content-Type: application/json',
                            '-H', f'x-opencode-session: {session}', '--data-binary', '@' + body_file],
                           input=f'Authorization: Bearer {key}\n'.encode(), capture_output=True)
        try:
            d = json.loads(p.stdout)
            d['choices'][0]
            break
        except (ValueError, KeyError, TypeError):  # rate limits and gateway hiccups
            if attempt == 3: sys.exit(f'call failed: {p.stdout[:300]!r} {p.stderr[:300]!r}')
            time.sleep(10 * (attempt + 1))
    u = d.get('usage') or {}
    cached = (u.get('prompt_tokens_details') or {}).get('cached_tokens') or u.get('prompt_cache_hit_tokens') or 0
    spent['prompt'] += u.get('prompt_tokens', 0); spent['cached'] += cached; spent['output'] += u.get('completion_tokens', 0)
    return (d['choices'][0]['message'].get('content') or '').strip(), {'prompt': u.get('prompt_tokens', 0), 'cached': cached, 'output': u.get('completion_tokens', 0)}


def render(o):
    t, d = o['type'], o.get('data') or {}
    if t == 'user/message':
        return 'User: ' + ''.join(c.get('text', '') for c in d.get('content', []) if c.get('type') == 'text')
    if t == 'assistant/message':
        parts = []
        for c in (d.get('message') or {}).get('content', []):
            if c.get('type') == 'text': parts.append(c['text'])
            elif c.get('type') == 'tool-call': parts.append(f"[tool {c.get('name')}] {c.get('arguments')}")
        return 'Assistant: ' + '\n'.join(parts) if parts else None
    if t == 'tool/result':
        return 'Tool result: ' + ''.join(c.get('text', '') for c in (d.get('message') or {}).get('content', []) if c.get('type') == 'text')
    return None


def load_case(sessions, zstd, scratch, sid, min_gap):
    src = [os.path.join(sessions, p, sid, 'session.v4.jsonl.zstd') for p in os.listdir(sessions)]
    src = next(p for p in src if os.path.exists(p))
    copy = os.path.join(scratch, 'copy.zst'); shutil.copyfile(src, copy)
    events = [json.loads(l) for l in subprocess.run([zstd, '-dcq', copy], capture_output=True, check=True).stdout.splitlines()]
    os.remove(copy)
    last_end = None
    for i, o in enumerate(events):
        if o['type'] == 'assistant/message': last_end = o['time']
        if o['type'] == 'user/message' and last_end and o['time'] - last_end >= min_gap * 1000:
            head = [x for x in (render(e) for e in events[:i]) if x]
            ask = render(o)[len('User: '):]
            truth = [x for x in (render(e) for e in events[i + 1:]) if x and x.startswith('Assistant')][:6]
            users = [k for k, x in enumerate(head) if x.startswith('User: ')]
            cut = users[-args.keep] if len(users) >= args.keep else 0
            return head, cut, ask, truth, (o['time'] - last_end) / 1000
    raise SystemExit(f'{sid}: no idle gap >= {min_gap}s followed by a user message')


ap = argparse.ArgumentParser()
ap.add_argument('--sessions', required=True, help='DSH sessions folder (read-only; each log is copied before decoding)')
ap.add_argument('--cases', required=True, help='file with one session id per line')
ap.add_argument('--zstd', default='zstd')
ap.add_argument('--scratch', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--keep', type=int, default=2, help='user turns kept verbatim after the summary (maocode keepRecentTurns)')
ap.add_argument('--min-gap', type=float, default=1500)
ap.add_argument('--cap-tokens', type=int, default=4_000_000)
args = ap.parse_args()
key = os.environ.get('OPENCODE_GO_API_KEY') or sys.exit('set OPENCODE_GO_API_KEY (run.sh reads it with `secret get`)')
os.makedirs(args.scratch, exist_ok=True)
spent = {'prompt': 0, 'cached': 0, 'output': 0}
results = []
for sid in [l.strip() for l in open(args.cases) if l.strip() and not l.startswith('#')]:
    head, cut, ask, truth, gap = load_case(args.sessions, args.zstd, args.scratch, sid, args.min_gap)
    transcript = '\n\n'.join(head)
    session = f'cache-expiry-{sid[-12:]}-{int(time.time())}'
    full, u_full = post(key, session, [{'role': 'user', 'content': transcript}, {'role': 'user', 'content': NEXT + ask}], 1500, spent, args.cap_tokens)
    summary, u_comp = post(key, session, [{'role': 'user', 'content': transcript}, {'role': 'user', 'content': SUMMARIZER + '\nSummarize the conversation above.'}], 8000, spent, args.cap_tokens)
    kept = '\n\n'.join(head[cut:])
    small = f'<summary>\n{summary}\n</summary>\n\n{kept}'
    after, u_after = post(key, session + '-c', [{'role': 'user', 'content': small}, {'role': 'user', 'content': NEXT + ask}], 1500, spent, args.cap_tokens)
    truth_text = '\n\n'.join(t[:3000] for t in truth)
    swap = len(results) % 2 == 1  # alternate positions against the judge's position bias
    first, second = (after, full) if swap else (full, after)
    verdict, u_judge = post(key, session + '-j', [{'role': 'system', 'content': JUDGE}, {'role': 'user', 'content': f'User message:\n{ask[:4000]}\n\nGround truth:\n{truth_text}\n\nCandidate A:\n{first}\n\nCandidate B:\n{second}'}], 2000, spent, args.cap_tokens)
    try:
        raw = json.loads(verdict[verdict.index('{'):verdict.rindex('}') + 1])
        a, b = ('b', 'a') if swap else ('a', 'b')
        score = {'full': raw[a], 'compacted': raw[b], 'full_wrong': raw[a + '_wrong'], 'compacted_wrong': raw[b + '_wrong']}
    except (ValueError, KeyError):
        score = {'unparsed': True}
    with open(os.path.join(args.scratch, sid + '.md'), 'w') as f:
        f.write(f'# {sid}\n\n## ask\n{ask}\n\n## full\n{full}\n\n## summary\n{summary}\n\n## after compaction\n{after}\n\n## judge\n{verdict}\n')
    row = {'session': sid, 'gap_s': gap, 'full': u_full, 'compaction': u_comp, 'after': u_after, 'judge': u_judge,
           'kept_user_turns': args.keep, 'score': score}
    results.append(row); print(json.dumps(row), flush=True)
json.dump({'model': f'opencode-go/{MODEL}', 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'spent': spent, 'cases': results}, open(args.out, 'w'), indent=1)
print('spent', spent)
