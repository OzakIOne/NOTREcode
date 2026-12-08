"""Quality of what an idle long thread does next: the whole transcript, maocode's summary + kept turns, or pruning.

For each case (a real root thread cut where it sat idle past the cache lifetime and the user came back):
  full      the whole transcript + the user's next message -> the agent's next move
  summary   the thread's own prefix + the summarizer brief as the last user turn (reads the cached prefix)
  compacted the summary + the last KEEP user turns + the user's next message
  pruned    the whole transcript with old tool results clipped (maocode's pruner: 4096 head + 1024 tail chars) for a
            subset of cases: the cheap arm that needs no model call besides the answer itself
  judges    each candidate next move is graded 1-5 against what the agent really did next, by every --judges model,
            with candidate labels rotated per case against position bias.

Writes scores and token counts only to --out: no transcript text (the threads are private). Answers and summaries go
to --scratch for inspection. --cap-usd stops the run before it spends more.
"""
import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common

SYSTEM = (
    'You are a coding agent working in a Jujutsu (jj) repository on the owner\'s machine. You plan, edit files with the '
    'patch tool, run tests and report evidence.\n\n' + ('Tool catalogue and project instructions follow.\n' * 60)
)
SUMMARIZER = (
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
JUDGE = (
    'You grade candidate "next moves" of a coding agent resuming a paused thread. You see the user\'s message, what the '
    'agent REALLY did next (ground truth), and candidates. For each candidate give a score 1-5: 5 = same direction and '
    'correct concrete facts (paths, commands, ids) as the ground truth; 3 = right direction, some facts missing or '
    'vague; 1 = wrong direction or invented facts. Also count facts the candidate states that contradict the ground '
    'truth. Reply with JSON only: {"<label>": n, "<label>_wrong": n, ...} for every label you were given.'
)
PRUNE_MIN_CHARS, PRUNE_HEAD, PRUNE_TAIL = 8192, 4096, 1024


def pruned_head(head, cut):
    """Clip tool results longer than maocode's 8 KB floor that sit before the kept turns (its default pruner)."""
    out, pruned, saved = [], [], 0
    for index, line in enumerate(head):
        if index < cut and line.startswith('Tool result: ') and len(line) > PRUNE_MIN_CHARS:
            body = line[len('Tool result: '):]
            whole_lines = body.split('\n')
            kept = body[:PRUNE_HEAD] + f'\n[… {len(body) - PRUNE_HEAD - PRUNE_TAIL:,} characters pruned …]\n' + body[-PRUNE_TAIL:]
            saved += len(body) - len(kept)
            pruned.append(len(whole_lines))
            out.append('Tool result: ' + kept)
        else:
            out.append(line)
    return out, len(pruned), saved


ap = argparse.ArgumentParser()
ap.add_argument('--sessions', required=True)
ap.add_argument('--cases', required=True)
ap.add_argument('--zstd', required=True)
ap.add_argument('--scratch', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--judges', default='deepseek-v4.1-flash,claude-haiku-5-5')
ap.add_argument('--prune-cases', type=int, default=10, help='how many cases also get the pruned arm (0 = none)')
ap.add_argument('--keep', type=int, default=2)
ap.add_argument('--max-tokens', type=int, default=700)
ap.add_argument('--summary-tokens', type=int, default=3500)
ap.add_argument('--cap-tokens', type=int, default=4_000_000)
ap.add_argument('--cap-usd', type=float, default=1.0)
args = ap.parse_args()
key = os.environ.get('OPENCODE_GO_API_KEY') or sys.exit('set OPENCODE_GO_API_KEY (run.sh reads it with `secret get`)')
os.makedirs(args.scratch, exist_ok=True)
judges = [j.strip() for j in args.judges.split(',') if j.strip()]
for judge in judges:
    if judge not in common.PRICES:
        sys.exit(f'no price for judge {judge}: add it to common.PRICES')
spent = {'prompt': 0, 'cached': 0, 'output': 0, 'usd': 0.0}
results = []


def post(label, model, messages, max_tokens, session, path):
    text, usage = common.post(key, model, messages, max_tokens, spent, args.cap_tokens, args.scratch, session)
    with open(path, 'a') as f:
        f.write(f'\n## {label} ({model})\n{text}\n')
    print(json.dumps({'case': os.path.basename(path), 'label': label, 'model': model, **usage,
                      'hit': round(usage['cached'] / usage['prompt'], 3) if usage['prompt'] else 0,
                      'usd': round(common.cost(model, usage), 4)}), flush=True)
    return text, usage


for index, sid in enumerate([l.strip() for l in open(args.cases) if l.strip() and not l.startswith('#')]):
    if spent['usd'] > args.cap_usd:
        print(f'stopped: spent ${spent["usd"]:.3f}, over --cap-usd', file=sys.stderr)
        break
    head, cut, ask, truth, gap = common.load_case(args.sessions, args.zstd, args.scratch, sid, args.keep)
    transcript = '\n\n'.join(head)
    session = f'quality2-{sid[-12:]}-{int(time.time())}'
    path = os.path.join(args.scratch, sid + '.md')
    open(path, 'w').write(f'# {sid}\n\n## ask\n{ask}\n')
    prompt_base = [{'role': 'system', 'content': SYSTEM}, {'role': 'user', 'content': transcript}]
    full, u_full = post('full', judges[0], prompt_base + [{'role': 'user', 'content': NEXT + ask}], args.max_tokens, session, path)
    summary, u_sum = post('summary', judges[0], prompt_base + [{'role': 'user', 'content': SUMMARIZER + '\nSummarize the conversation above.'}], args.summary_tokens, session, path)
    kept = '\n\n'.join(head[cut:])
    comp, u_comp = post('compacted', judges[0], [{'role': 'system', 'content': SYSTEM},
                                                 {'role': 'user', 'content': f'<summary>\n{summary}\n</summary>\n\n{kept}'},
                                                 {'role': 'user', 'content': NEXT + ask}], args.max_tokens, session + '-c', path)
    candidates = {'full': full, 'compacted': comp}
    arms = {'full': u_full, 'summary': u_sum, 'compacted': u_comp}
    if index < args.prune_cases:
        out, n_pruned, saved = pruned_head(head, cut)
        pr, u_pr = post('pruned', judges[0], [{'role': 'system', 'content': SYSTEM},
                                             {'role': 'user', 'content': '\n\n'.join(out)},
                                             {'role': 'user', 'content': NEXT + ask}], args.max_tokens, session + '-p', path)
        candidates['pruned'] = pr
        arms['pruned'] = u_pr
    labels = 'abc'[: len(candidates)]
    truth_text = '\n\n'.join(t[:3000] for t in truth)
    scores = {}
    for judge in judges:
        keys = list(candidates)
        rotate = index % len(keys)  # rotate which candidate gets the first label, against position bias
        ordered = keys[rotate:] + keys[:rotate]
        assign = dict(zip(labels, ordered))
        shown = '\n\n'.join(f'Candidate {label.upper()}:\n{candidates[name]}' for label, name in assign.items())
        asked = f'User message:\n{ask[:4000]}\n\nGround truth:\n{truth_text}\n\n{shown}'
        verdict, usage = post(f'judge:{judge}', judge, [{'role': 'system', 'content': JUDGE}, {'role': 'user', 'content': asked}], 1200, session + '-j', path)
        try:
            raw = json.loads(verdict[verdict.index('{'):verdict.rindex('}') + 1])
            raw = {str(k).lower(): v for k, v in raw.items()}  # judges answer "A"/"B" or "a"/"b"
            scores[judge] = {assign[label]: {'score': raw[label], 'wrong': raw.get(label + '_wrong')} for label in assign if label in raw}
        except (ValueError, KeyError):
            scores[judge] = {'unparsed': True}
    row = {'session': sid, 'gap_s': round(gap), 'case_index': index, 'arms': arms, 'judges': scores,
           'summary_chars': len(summary), 'kept_user_turns': args.keep}
    if index < args.prune_cases:
        row['pruned'] = {'results': n_pruned, 'chars_saved': saved}
    results.append(row)
    with open(args.out, 'w') as f:
        json.dump({'models': {'answer': judges[0], 'judges': judges}, 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                   'spent': spent, 'cases': results}, f, indent=1)
print('spent', json.dumps(spent))
