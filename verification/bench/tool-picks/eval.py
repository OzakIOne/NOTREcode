"""Score first choices without executing any of the requests."""
import json
import os
from pathlib import Path
import subprocess
import sys

import tiktoken

cases = {
    "threads.get": ["Open archived thread abc123 by ID.", "What's the title of thread abc123?"],
    "threads.list": ["Show my most recently updated threads.", "Which threads on the first page have never had a message?"],
    "threads.create": ["Start an empty thread for release planning.", "Create a thread called Database migration."],
    "messages.send": ["Post 'Ready for review' in thread abc123.", "Send the file report.csv to thread abc123."],
    "messages.list": ["Read the newest reply in thread abc123.", "Show the first page of conversation abc123.", "What was the first message in thread abc123?"],
    "inbox.list": ["Which approvals are waiting for me?", "Show my snoozed notices.", "Who answered my inbox requests?"],
    "runs.get": ["Is run def456 still going?", "What output did run def456 produce?"],
    "runtime.info": ["Is hot reload on here?", "Which settings need a restart?", "Where is the active database stored?"],
    "tools.search": ["Find a tool for exporting settings.", "What capabilities match /backup/?"],
    "tools.describe": ["Show the input schema for runs.list.", "Look up the full calling contract for plugins.list."],
    "tools.call": ["Invoke the hidden operation plugins.list with empty input.", "Execute runs.list with the already validated input {}."],
}


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def main(directory):
    tools = json.loads((directory / "tools.json").read_text())
    names = [tool["name"] for tool in tools]
    if set(names) != cases.keys() or len(names) != len(cases):
        raise ValueError(f"Review cases for changed surface {names}")
    encoder = tiktoken.get_encoding("o200k_base")
    tokens = lambda text: len(encoder.encode_ordinary(text))
    for tool in sorted(tools, key=lambda row: -tokens(row["description"])):
        text = compact(tool)
        print(tool["name"], len(text), tokens(text), tokens(tool["description"]))
    catalog = compact(tools)
    print("array", len(catalog), tokens(catalog), flush=True)
    rows = sorted((question, name) for name, questions in cases.items() for question in questions)
    prompt = ("Classify each independent request by the first tool to pick from this JSON catalog. "
              "Never execute requests or use tools. Return only a JSON array of tool names in request order.\n"
              + catalog + "\n" + compact([q for q, _ in rows]))
    output = directory.resolve() / "choices.json"
    subprocess.run(["codex", "exec", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check",
                    "-s", "read-only", "-m", "gpt-6.3-astra", "-c", 'model_reasoning_effort="low"',
                    "-c", "project_doc_max_bytes=0", "-o", str(output), "-"],
                   input=prompt, text=True, cwd=directory, check=True,
                   env={**os.environ, "CODEX_HOME": str(Path.home() / ".notrecode/ai-accounts/profiles/codex/codex-1")})
    picks = json.loads(output.read_text())
    if not isinstance(picks, list) or len(picks) != len(rows):
        raise ValueError("Expected one choice per request")
    misses = [(q, expected, pick) for (q, expected), pick in zip(rows, picks) if expected != pick]
    print(len(rows) - len(misses), "/", len(rows), misses)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
