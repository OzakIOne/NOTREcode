"""Measured cache hits on the real OpenCode Go gateway, for the two request shapes maocode's idle strategies send.

For each case (a real DSH thread with its real transcript):
  full      the thread's system prompt and transcript, then the next question            -> expects a cache write
  summary   the same bytes, then the summarizer brief as the last user turn             -> the prefix-reusing summary
  own       the summarizer's OWN system prompt and one user turn holding the transcript -> the shape maocode had
  ping      `full` again after --ping-after seconds, max_tokens 1                      -> keep-warm
  altered   `full` with one changed character in the system prompt                      -> the falsifying control

Every call reports the provider's own cached_tokens. `altered` proves a hit needs the identical prefix, `own` that a
different system prompt loses it, so a `ping`/`summary` hit means the shape reused the prefix the thread wrote.
"""
import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common

# A stand-in for maocode's frozen system prompt (its agent prompt + instruction files + tool catalogue). The point is
# that it is byte-identical across the calls a thread makes, not its exact text: the provider caches tokens.
SYSTEM = (
    'You are a coding agent working in a Jujutsu (jj) repository on the owner\'s machine. You plan, edit files with the '
    'patch tool, run tests and report evidence.\n\n' + ('Tool catalogue and project instructions follow.\n' * 400)
)
OWN_SUMMARIZER = (
    'You summarize the earlier part of a conversation between a user and a coding agent so the agent can continue '
    'without it. Keep: the goal and constraints the user stated, decisions made, files and commands involved, what was '
    'done and verified, and open problems. Drop: chit-chat, repeated tool output, and anything already superseded. '
    'Write plain prose and short lists, no preamble.'
)
NEXT = (
    'The conversation above was paused for a while; the user is back. Their message follows. Answer with your next move '
    'only: a short numbered plan (at most 8 lines) naming the concrete files, commands, revisions and facts from the '
    'conversation you rely on. Do not call tools.\n\nUser: '
)


def request(transcript, instruction, system=SYSTEM):
    return [{'role': 'system', 'content': system}, {'role': 'user', 'content': transcript},
            {'role': 'user', 'content': instruction}]


def hit(usage):
    return round(usage['cached'] / usage['prompt'], 3) if usage['prompt'] else 0.0


ap = argparse.ArgumentParser()
ap.add_argument('--sessions', required=True)
ap.add_argument('--cases', required=True)
ap.add_argument('--zstd', required=True)
ap.add_argument('--scratch', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--steps', default='summary,warm,controls', help='comma list: summary,warm,controls')
ap.add_argument('--ping-after', type=float, default=120)
ap.add_argument('--controls-on', type=int, default=0, help='case index that also runs the own/altered controls')
ap.add_argument('--cap-usd', type=float, default=0.2)
args = ap.parse_args()
key = os.environ.get('OPENCODE_GO_API_KEY') or sys.exit('set OPENCODE_GO_API_KEY (run.sh reads it with `secret get`)')
os.makedirs(args.scratch, exist_ok=True)
model = 'deepseek-v4.1-flash'
spent = {'prompt': 0, 'cached': 0, 'output': 0, 'usd': 0.0}
steps = set(args.steps.split(','))
results = []
for index, sid in enumerate([l.strip() for l in open(args.cases) if l.strip() and not l.startswith('#')]):
    head, cut, ask, truth, gap = common.load_case(args.sessions, args.zstd, args.scratch, sid)
    transcript = '\n\n'.join(head)
    session = f'live-cache-{sid[-12:]}-{int(time.time())}'
    row = {'session': sid, 'idle_gap_s': round(gap), 'prompt_tokens': 0, 'calls': {}}

    def call(label, messages, max_tokens):
        text, usage = common.post(key, model, messages, max_tokens, spent, 10**9, args.scratch, session)
        row['calls'][label] = {'usage': usage, 'hit': hit(usage), 'usd': round(common.cost(model, usage), 5)}
        print(json.dumps({'session': sid, 'call': label, **row['calls'][label]}), flush=True)
        if spent['usd'] > args.cap_usd:
            print(f'stopped: spent ${spent["usd"]:.3f}, over --cap-usd {args.cap_usd}', file=sys.stderr)
        return text

    full = request(transcript, NEXT + ask)
    call('full', full, 200)
    row['prompt_tokens'] = row['calls']['full']['usage']['prompt']
    if 'summary' in steps:
        text = call('summary', request(transcript, OWN_SUMMARIZER + '\nSummarize the conversation above.'), 1200)
        row['summary_tokens'] = max(0, 1)  # the provider counts output tokens; kept for the note
        row['summary_chars'] = len(text)
    if 'controls' in steps and index == args.controls_on:
        own = [{'role': 'system', 'content': OWN_SUMMARIZER},
               {'role': 'user', 'content': transcript + '\n\nSummarize the conversation above.'}]
        call('own_summarizer', own, 1200)
        altered = [{'role': 'system', 'content': '!' + SYSTEM[1:]},
                   {'role': 'user', 'content': transcript}, {'role': 'user', 'content': NEXT + ask}]
        call('altered_ping', altered, 1)
    if 'warm' in steps:
        time.sleep(args.ping_after)
        call('ping', [{**m} for m in full], 1)
    results.append(row)
    if spent['usd'] > args.cap_usd:
        break
os.makedirs(os.path.dirname(args.out), exist_ok=True)
json.dump({'model': model, 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'spent': spent, 'cases': results},
          open(args.out, 'w'), indent=1)
print('spent', json.dumps(spent))
