import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

REQUEST = "Take a screenshot of your screen and show it to me."
BEFORE = "I'll capture my own screen first."
AFTER = "\n\nI couldn't take one. The machine I run on has no display, so I have no screen to capture."
ARGS = {"action": "capture", "app": "screen", "mode": "vision"}
ERROR = ("capture failed: cua-driver get_desktop_state failed: Capture error: $DISPLAY variable not set and no value was provided explicitly "
         "— no usable display detected: neither $DISPLAY (X11) nor $WAYLAND_DISPLAY is set. "
         "Start an X server / Wayland compositor (or Xvfb for headless) before running cua-driver.")
CHUNK = 24


def derive(lines: list[str]) -> str:
    rows = [json.loads(line) for line in lines]
    asked = rows[1]["params"]["text"]

    def swap(value):
        if isinstance(value, dict):
            return {key: swap(item) for key, item in value.items()}
        if isinstance(value, list):
            return [swap(item) for item in value]
        return REQUEST if value == asked else value

    rows = [swap(row) for row in rows]
    rows[0].pop("media", None)
    deltas = [row["push"]["params"]["payload"] for row in rows if row.get("push", {}).get("params", {}).get("type") == "message.delta"]
    spoken = [payload for payload in deltas if payload.get("text") is not None]
    before = [payload for payload in spoken if payload["offset"] < len(BEFORE)]
    after = spoken[len(before):]
    for said, pieces in ((BEFORE, before), (AFTER, after)):
        start = pieces[0]["offset"]
        for at, payload in enumerate(pieces):
            last = at == len(pieces) - 1
            payload["text"] = said[at * CHUNK:] if last else said[at * CHUNK:(at + 1) * CHUNK]
            payload["offset"] = start + at * CHUNK
            if payload["text"] == "":
                sys.exit("the reply is too short for the fixture's deltas")
    for row in rows:
        params = row.get("push", {}).get("params", {})
        payload = params.get("payload", {})
        kind = params.get("type")
        if payload.get("name") == "screenshot":
            payload["name"] = "computer_use"
            if "tool_name" in payload:
                payload.update(tool_name="computer_use", args=ARGS)
            if kind == "tool.complete":
                payload.update(is_error=True, result=json.dumps({"error": ERROR}), image_path=None)
        for stored in row.get("stored", []):
            if stored["role"] == "tool":
                stored["name"] = "computer_use"
            elif stored["role"] == "assistant":
                stored["text"] = BEFORE if stored["row_id"] == 2 else AFTER.strip()
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)


if __name__ == "__main__":
    built = derive((HERE / "images.jsonl").read_text().splitlines())
    target = HERE / "no-display.jsonl"
    if sys.argv[1:] == ["--check"]:
        same = target.exists() and target.read_text() == built
        print("PASS: no-display.jsonl is what this script writes" if same else "FAIL: no-display.jsonl is stale; run this script without --check")
        sys.exit(0 if same else 1)
    target.write_text(built)
