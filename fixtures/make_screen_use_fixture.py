import copy
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

SECOND_ID = "call_screen_second"
SECOND_START = 4000
SECOND_TAKES = 300
SHIFT = 4000 + SECOND_TAKES + 4 - 580


def kind(row):
    return row.get("push", {}).get("params", {}).get("type")


def derive(lines: list[str]) -> str:
    rows = [json.loads(line) for line in lines]
    first_start = next(at for at, row in enumerate(rows) if kind(row) == "tool.start")
    first_done = next(at for at, row in enumerate(rows) if kind(row) == "tool.complete")
    start, done = copy.deepcopy(rows[first_start]), copy.deepcopy(rows[first_done])
    first_id = start["push"]["params"]["payload"]["tool_id"]
    for row, at in ((start, SECOND_START), (done, SECOND_START + SECOND_TAKES)):
        row["at"] = at
        row["push"]["params"]["seq"] = rows[first_done]["push"]["params"]["seq"] + (1 if row is start else 2)
        for payload in (row["push"]["params"]["payload"],):
            payload["tool_id"] = payload["tool_call_id"] = SECOND_ID
    done["push"]["params"]["payload"]["duration_s"] = SECOND_TAKES / 1000
    for row in rows[first_done + 1:]:
        if "at" in row:
            row["at"] += SHIFT
        params = row.get("push", {}).get("params", {})
        if "seq" in params:
            params["seq"] += 2
        for stored in row.get("stored", []):
            stored["timestamp"] += SHIFT / 1000
    for row in rows[first_done + 1:]:
        stored = row.get("stored")
        if stored:
            tool = next(item for item in stored if item["role"] == "tool")
            second = {**tool, "tool_call_id": SECOND_ID, "timestamp": tool["timestamp"] - (SHIFT - SECOND_START - SECOND_TAKES) / 1000 + 0.001}
            stored.insert(stored.index(tool) + 1, second)
    rows[first_done + 1:first_done + 1] = [start, done]
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)


if __name__ == "__main__":
    built = derive((HERE / "no-display.jsonl").read_text().splitlines())
    target = HERE / "screen-use.jsonl"
    if sys.argv[1:] == ["--check"]:
        same = target.exists() and target.read_text() == built
        print("PASS: screen-use.jsonl is what this script writes" if same else "FAIL: screen-use.jsonl is stale; run this script without --check")
        sys.exit(0 if same else 1)
    target.write_text(built)
