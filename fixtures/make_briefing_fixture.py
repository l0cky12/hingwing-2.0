import copy
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("make_math_fixture", HERE / "make_math_fixture.py")
math_fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(math_fixture)

REQUEST = "What is left before the 0.2 release?"
REPLY = """## Where 0.2 stands

Two blockers are left, and both have a fix in review. The rest of the list is done.

### Blockers

- **Rename keeps both copies** — renaming a note on two machines keeps both files. See [Rename keeps both copies](https://github.com/octo-org/notes/issues/42).
- **Slow first launch** — the search index builds before the window shows. The fix moves it into `indexInBackground()`.
- **Docs** — the [release checklist](https://example.com/release-checklist) still names the old `--sync` flag.

### Before you tag

Run the migration once on a copy of your notes:

```sh
notes migrate --dry-run ~/notes
notes tag v0.2.0
```

Then publish the build from the `release/0.2` branch."""

COMMAND = "gh issue list --label blocker --state open"
OUTPUT = "42  Rename keeps both copies   blocker, sync\n57  Slow first launch          blocker, perf"


def tool_frames(admission_id: str) -> list[dict]:
    """The errand's `ls` call (generating, the empty delta, start, complete, agent.step), asked as a `gh issue list`."""
    errand = [json.loads(line) for line in (HERE / "errand.jsonl").read_text().splitlines()]
    frames = copy.deepcopy(errand[22:27])
    types = [frame["push"]["params"]["type"] for frame in frames]
    if types != ["tool.generating", "message.delta", "tool.start", "tool.complete", "agent.step"]:
        sys.exit(f"errand.jsonl moved its terminal call: {types}")
    for frame in frames:
        params = frame["push"]["params"]
        params["admission_id"] = admission_id
        payload = params["payload"]
        if "args" in payload:
            payload["args"] = {"command": COMMAND}
            payload["context"] = COMMAND
        if "result" in payload:
            payload["result"] = json.dumps({"output": OUTPUT, "exit_code": 0, "error": None, "cwd": "/home/user/notes"})
    return frames


def splice(built: str) -> str:
    rows = [json.loads(line) for line in built.splitlines()]
    first = next(at for at, row in enumerate(rows) if row.get("push", {}).get("params", {}).get("type") == "message.delta")
    anchor = rows[first]
    frames = tool_frames(anchor["push"]["params"]["admission_id"])
    base_at, base_seq = anchor["at"], anchor["push"]["params"]["seq"]
    errand_start = frames[0]["at"]
    for index, frame in enumerate(frames):
        frame["at"] = base_at + frame["at"] - errand_start
        frame["push"]["params"]["seq"] = base_seq + index
    shift_at = frames[-1]["at"] + 34 - base_at
    for row in rows[first:]:
        row["at"] += shift_at
        if "push" in row and "seq" in row["push"]["params"]:
            row["push"]["params"]["seq"] += len(frames)
        for stored in row.get("stored", []):
            stored["timestamp"] = round(stored["timestamp"] + shift_at / 1000, 6)
    out = [*rows[:first], *frames, *rows[first:]]
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in out)


built = splice(math_fixture.derive((HERE / "markdown.jsonl").read_text().splitlines(), REQUEST, REPLY))
target = HERE / "briefing.jsonl"
if sys.argv[1:] == ["--check"]:
    same = target.exists() and target.read_text() == built
    print("PASS: briefing.jsonl is what this script writes" if same else "FAIL: briefing.jsonl is stale; run this script without --check")
    sys.exit(0 if same else 1)
target.write_text(built)
