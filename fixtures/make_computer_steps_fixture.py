"""Write fixtures/computer-steps.jsonl: a turn of three `computer_use` captures, one for each shape a result arrives in.

Run:  python3 -I fixtures/make_computer_steps_fixture.py [--check]

It reshapes computer-capture.jsonl (run make_computer_fixture.py first). The second capture passes the gateway's cap, so its
result is the 32 KiB prefix, as Hermes's `gateway/session_tool_events.py` sends it. The third failed with no display.
"""
import base64
import copy
import json
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHUNK = 24
GAP_MS = 34
TOOL_MS = 300

CLOSING = "\n\nThe first capture worked and the second was too big to show whole. The third found no display."

NO_DISPLAY = (
    "capture failed: cua-driver get_desktop_state failed: Capture error: $DISPLAY variable not set and no value was provided "
    "explicitly — no usable display detected: neither $DISPLAY (X11) nor $WAYLAND_DISPLAY is set. Start an X server / Wayland "
    "compositor (or Xvfb for headless) before running cua-driver."
)

GATEWAY_PREFIX = 32 * 1024
GATEWAY_CAP = 64 * 1024


def kind(row: dict) -> str | None:
    return row.get("push", {}).get("params", {}).get("type")


def build(source: list[str]) -> str:
    rows = [json.loads(line) for line in source]
    header, stored = rows[0], rows[-1]
    kinds = [kind(row) for row in rows]
    first = kinds.index("tool.generating")
    live = rows[first:first + 5]
    assert [kind(row) for row in live] == ["tool.generating", "message.delta", "tool.start", "tool.complete", "agent.step"]
    first_call = live[2]["push"]["params"]["payload"]["tool_id"]
    shot = live[3]["push"]["params"]["payload"]["image_path"]
    whole = json.loads(live[3]["push"]["params"]["payload"]["result"])

    noise = random.Random(411).randbytes(60_000)
    png = base64.b64decode(whole["content"][1]["image_url"]["url"].split(",", 1)[1])
    assert whole["content"][0]["text"] == whole["text_summary"]
    summary = whole["text_summary"].replace("Full screen (composited)", "Full screen (busy)")
    assert summary != whole["text_summary"]
    busy = {**whole, "text_summary": summary, "content": [{**whole["content"][0], "text": summary}, {"type": "image_url", "image_url": {"url": "data:image/png;base64," + base64.b64encode(png + noise).decode()}}]}
    busy_json = json.dumps(busy)
    assert len(busy_json) > GATEWAY_CAP
    cut = json.dumps({"output": busy_json[:GATEWAY_PREFIX], "truncated": True})

    def again(call: str, iteration: int, result: str, failed: bool) -> list[dict]:
        block = copy.deepcopy(live)
        for row in block:
            payload = row["push"]["params"]["payload"]
            if kind(row) in ("tool.start", "tool.complete"):
                payload.update(tool_id=call, tool_call_id=call)
            if kind(row) == "tool.complete":
                payload.update(result=result, is_error=failed, image_path=None if failed else shot)
            if kind(row) == "agent.step":
                payload["iteration"] = iteration
        return block

    calls = [first_call, "call_5e0b7a1c3d9f4e2a8b6c1d70", "call_c41d8f2e6a7b49035e1f9a28"]
    steps = [
        live,
        again(calls[1], 3, cut, False),
        again(calls[2], 4, json.dumps({"error": NO_DISPLAY}), True),
    ]

    delta = rows[kinds.index("message.delta", first + 5)]
    closing = [copy.deepcopy(delta) for _ in range(0, len(CLOSING), CHUNK)]
    for row, at in zip(closing, range(0, len(CLOSING), CHUNK)):
        row["push"]["params"]["payload"].update(text=CLOSING[at:at + CHUNK], offset=30 + at)

    complete = rows.index(next(row for row in rows if kind(row) == "message.complete"))
    story = [*rows[1:first], *[row for block in steps for row in block], *closing, *rows[complete:-1]]

    out, at, seq = [header], 0, 0
    for index, row in enumerate(story):
        at += 0 if index == 0 else TOOL_MS if kind(row) == "tool.complete" else GAP_MS
        row["at"] = at
        if "push" in row:
            seq += 1
            row["push"]["params"]["seq"] = seq
        out.append(row)

    began = stored["stored"][0]["timestamp"]
    capture = {"action": "capture", "app": "screen", "mode": "vision"}
    wrapped = [
        {"role": "tool", "name": "tool_call", "context": "Computer Use", "tool_call_id": call, "args": {"calls": [{"name": "computer_use", "arguments": capture}]}, "timestamp": round(began + 0.5 + 0.1 * at, 6)}
        for at, call in enumerate(calls)
    ]
    stored["at"] = at + 4
    stored["stored"] = [
        stored["stored"][0],
        stored["stored"][1],
        *wrapped,
        {"role": "assistant", "text": CLOSING.lstrip("\n"), "timestamp": round(began + at / 1000, 6), "row_id": 6},
    ]
    done = next(row for row in out if kind(row) == "message.complete")
    done["push"]["params"]["payload"]["persisted_turn"].update(row_ids=[1, 2, 3, 4, 5, 6], final_assistant_row_id=6)
    header["media"] = {shot: header["media"][shot]}
    out.append(stored)
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in out)


if __name__ == "__main__":
    built = build((HERE / "computer-capture.jsonl").read_text().splitlines())
    target = HERE / "computer-steps.jsonl"
    if sys.argv[1:] == ["--check"]:
        same = target.exists() and target.read_text() == built
        print("PASS: computer-steps.jsonl is what this script writes" if same else "FAIL: computer-steps.jsonl is stale; run this script without --check")
        sys.exit(0 if same else 1)
    target.write_text(built)
