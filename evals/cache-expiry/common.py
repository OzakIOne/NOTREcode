"""Shared helpers for the cache-expiry evals: read one DSH session log read-only, render it, call a gateway model.

The key never reaches a file or stdout: callers pass it in the environment and this module only builds the header.
Prices are the OpenCode Go gateway's own (`/inference/go/v1/models`), in dollars per million tokens, with its 2x peak
multiplier (weekdays 01:00-04:00 and 06:00-10:00 UTC) applied to the reported cost.
"""
import datetime
import json
import os
import shutil
import subprocess
import sys
import time

API = 'https://opencode.ai/inference/go/openai/v1/chat/completions'
# model: (uncached input, cache read, output) in dollars per million tokens, gateway list 2026-12-08
PRICES = {
    'deepseek-v4.1-flash': (0.15, 0.003, 0.6),
    'claude-haiku-5-5': (0.1, 0.01, 0.5),
}


def peak_multiplier(now=None):
    now = now or datetime.datetime.now(datetime.timezone.utc)
    if now.weekday() >= 5:
        return 1.0
    hour = now.hour
    return 2.0 if (1 <= hour < 4 or 6 <= hour < 10) else 1.0


def cost(model, usage, now=None):
    """Dollars for one call's usage, at the gateway's list price and its peak multiplier."""
    prompt = usage.get('prompt', 0)
    cached = usage.get('cached', 0)
    output = usage.get('output', 0)
    uncached_in, cache_in, out = PRICES[model]
    m = peak_multiplier(now)
    return m * ((prompt - cached) * uncached_in + cached * cache_in + output * out) / 1e6


def render(o):
    t, d = o['type'], o.get('data') or {}
    if t == 'user/message':
        return 'User: ' + ''.join(c.get('text', '') for c in d.get('content', []) if c.get('type') == 'text')
    if t == 'assistant/message':
        parts = []
        for c in (d.get('message') or {}).get('content', []):
            if c.get('type') == 'text':
                parts.append(c['text'])
            elif c.get('type') == 'tool-call':
                parts.append(f"[tool {c.get('name')}] {c.get('arguments')}")
        return 'Assistant: ' + '\n'.join(parts) if parts else None
    if t == 'tool/result':
        return 'Tool result: ' + ''.join(c.get('text', '') for c in (d.get('message') or {}).get('content', []) if c.get('type') == 'text')
    return None


def events(sessions, zstd, scratch, sid):
    """Decode one session log. The log is copied before decoding and the copy is deleted: the original is never opened twice."""
    src = [os.path.join(sessions, p, sid, 'session.v4.jsonl.zstd') for p in os.listdir(sessions)]
    src = next((p for p in src if os.path.exists(p)), None)
    if src is None:
        raise SystemExit(f'{sid}: no log under {sessions}')
    copy = os.path.join(scratch, f'copy-{os.getpid()}-{time.time_ns()}.zst')  # unique: evals can run side by side
    shutil.copyfile(src, copy)
    try:
        p = subprocess.run([zstd, '-dcq', copy], capture_output=True, check=True)
    finally:
        os.remove(copy)
    return [json.loads(line) for line in p.stdout.splitlines()]


def split_case(session_events, keep=2, min_gap=1500):
    """Cut at the first idle gap the user came back from: (transcript lines, index the kept turns start, ask, truth).

    `truth` is what the agent really did next, the ground truth the judges compare against.
    """
    last_end = None
    for i, o in enumerate(session_events):
        if o['type'] == 'assistant/message':
            last_end = o['time']
        if o['type'] == 'user/message' and last_end and o['time'] - last_end >= min_gap * 1000:
            head = [x for x in (render(e) for e in session_events[:i]) if x]
            ask = render(o)[len('User: '):]
            truth = [x for x in (render(e) for e in session_events[i + 1:]) if x and x.startswith('Assistant')][:6]
            users = [k for k, x in enumerate(head) if x.startswith('User: ')]
            cut = users[-keep] if len(users) >= keep else 0
            return head, cut, ask, truth, (o['time'] - last_end) / 1000
    raise SystemExit('no idle gap >= %ss followed by a user message' % min_gap)


def load_case(sessions, zstd, scratch, sid, keep=2, min_gap=1500):
    return split_case(events(sessions, zstd, scratch, sid), keep, min_gap)


def post(key, model, messages, max_tokens, spent, cap_tokens, scratch, session, max_attempts=4):
    """One chat-completions call. Stops the whole run when the prompt-token budget is gone (the $ cap)."""
    if spent['prompt'] > cap_tokens:
        sys.exit(f'stopped: spent {spent["prompt"]} prompt tokens, over the --cap-tokens {cap_tokens}')
    body = json.dumps({'model': model, 'messages': messages, 'max_tokens': max_tokens, 'reasoning_effort': 'low'}).encode()
    body_file = os.path.join(scratch, f'request-{os.getpid()}-{time.time_ns()}.json')
    with open(body_file, 'wb') as f:
        f.write(body)
    for attempt in range(max_attempts):
        p = subprocess.run(
            ['curl', '-sS', '--max-time', '900', API,
             '-H', '@-', '-H', 'Content-Type: application/json', '-H', f'x-opencode-session: {session}',
             '--data-binary', '@' + body_file],
            input=f'Authorization: Bearer {key}\n'.encode(), capture_output=True)
        try:
            d = json.loads(p.stdout)
            d['choices'][0]
            break
        except (ValueError, KeyError, TypeError):  # rate limits and gateway hiccups
            if attempt == max_attempts - 1:
                sys.exit(f'call failed: {p.stdout[:300]!r} {p.stderr[:300]!r}')
            time.sleep(10 * (attempt + 1))
    u = d.get('usage') or {}
    cached = (u.get('prompt_tokens_details') or {}).get('cached_tokens') or u.get('prompt_cache_hit_tokens') or 0
    usage = {'prompt': u.get('prompt_tokens', 0), 'cached': cached, 'output': u.get('completion_tokens', 0)}
    spent['prompt'] += usage['prompt']
    spent['cached'] += cached
    spent['output'] += usage['output']
    spent['usd'] += cost(model, usage)
    return (d['choices'][0]['message'].get('content') or '').strip(), usage
