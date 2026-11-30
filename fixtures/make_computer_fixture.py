"""Write fixtures/computer-capture.jsonl: a turn whose two steps each name an image on the Hermes machine.

Run:  python3 -I fixtures/make_computer_fixture.py [--check]

It also writes fixtures/computer-unproduced.jsonl, the same turn with a reply whose `MEDIA:` line names `OTHER`.

The turn is derived from images.jsonl, with its frames reshaped to what a live Hermes sent Highwing for the same
request on 2026-11-29 (a `computer_use` capture, then a `vision_analyze`):

- `computer_use` answers `image_path` under the launch profile's `cache/images`, which `GET /api/media` serves.
- `vision_analyze` answers the `image_path` it was given, here a file under /tmp, which only
  `GET /api/fs/read-data-url` serves.
- The reply ends with the `MEDIA:` line Hermes's system prompt asks for.

The header's `media` holds both images by path, so the fake Hermes machine serves them and a `--fixture` run reads them.
It also holds `OTHER`, a screenshot of another chat that no step of this one names.

The header's `messages` holds the rows `GET /api/sessions/{id}/messages` sends for the chat, as a live Hermes stored them:
each tool row with its `tool_name`, and the capture's summary as its `content`, which names the file it saved.
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHUNK = 24
GAP_MS = 34

HOME = "/tmp/hermes-proto-home"
SHOT = f"{HOME}/cache/images/computer_use_8852c18c5a5848f8aa6feedf2d5fc541.png"
CROP = "/tmp/hermes-proto-work/crop-855.png"
OTHER = f"{HOME}/cache/images/computer_use_0f1e2d3c4b5a69788796a5b4c3d2e1f0.png"
OLD_SHOT = "/tmp/hermes-proto-work/dashboard.png"
OLD_CHART = "https://example.com/signups-chart.png"

REQUEST = "Take a screenshot of your screen, look at the chart on it, and show me the screenshot."
OPENING = "I'll capture the screen first."
CLOSING = "\n\nThe screen shows the dashboard, and its chart is last week's signups.\n\nMEDIA:{}"

SUMMARY = (
    "capture mode=vision 640x400 app=screen window='Full screen (composited)'\n0 interactable element(s):\n"
    f"  (shareable screenshot saved to {SHOT})\n"
    "  (full-screen capture has no interactable elements; to act on what you see, call capture(app='<AppName>') for that app's "
    "clickable element list, or capture(app='desktop') for the desktop shell (wallpaper icons / taskbar) with elements)"
)
QUESTION = "What does the chart on this screen show?"
LOADED = f"Image loaded into your context — you can see it natively now. Use your built-in vision to answer the user.\n\nQuestion: {QUESTION}"


def multimodal(text: str, png: str, meta: dict | None = None) -> str:
    body = {"_multimodal": True, "content": [{"type": "text", "text": text}, {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{png}"}}], "text_summary": text}
    return json.dumps(body if meta is None else {**body, "meta": meta})


def build(lines: list[str], shown: str) -> str:
    rows = [json.loads(line) for line in lines]
    kinds = [row.get("push", {}).get("params", {}).get("type") for row in rows]
    header, stored = rows[0], rows[-1]
    closing = CLOSING.format(shown)
    old_request = rows[1]["params"]["text"]
    shot_png, crop_png = header["media"][OLD_SHOT], header["media"][OLD_CHART]
    header["media"] = {SHOT: shot_png, CROP: crop_png, OTHER: crop_png}

    def swap(value):
        if isinstance(value, dict):
            return {key: swap(item) for key, item in value.items()}
        if isinstance(value, list):
            return [swap(item) for item in value]
        return REQUEST if value == old_request else value

    def frame(kind: str, payload: dict | None = None) -> dict:
        made = json.loads(json.dumps(rows[kinds.index(kind)]))
        if payload is not None:
            made["push"]["params"]["payload"] = payload
        return made

    def said(text: str, after: str = "") -> list[tuple[dict, int]]:
        streamed = rows[kinds.index("message.delta")]["push"]["params"]["payload"]
        return [(frame("message.delta", {**streamed, "text": text[at:at + CHUNK], "offset": len(after) + at}), GAP_MS) for at in range(0, len(text), CHUNK)]

    def step(generating: str, call: str, name: str, context: str, args: dict, result: str, image: str, took_ms: int) -> list[tuple[dict, int]]:
        named = {"tool_id": call, "name": name, "context": context, "tool_call_id": call, "tool_name": name, "args": args}
        done = {**named, "is_error": False, "result": result, "duration_s": took_ms / 1000, "inline_diff": None, "image_path": image}
        return [(frame("tool.generating", {"name": generating}), 64), (frame("message.delta", {"text": None}), 4), (frame("tool.start", named), 4), (frame("tool.complete", done), took_ms)]

    capture = {"action": "capture", "app": "screen", "mode": "vision"}
    look = {"image_url": CROP, "question": QUESTION}
    first_delta = kinds.index("message.delta")
    story = [
        *[(swap(row), row["at"] - rows[at - 1]["at"] if at > 1 else 0) for at, row in enumerate(rows[1:first_delta], start=1)],
        *said(OPENING),
        # Live, a tool reached through tool search is announced as `tool_call` and starts as itself.
        *step("tool_call", "call_9a1c4d5a7059445fb12bf341", "computer_use", "", capture,
              multimodal(SUMMARY, shot_png, {"mode": "vision", "width": 640, "height": 400, "elements": 0, "png_bytes": len(shot_png) * 3 // 4, "screenshot_path": SHOT}), SHOT, 438),
        (frame("agent.step", {"iteration": 2}), 4),
        *step("vision_analyze", "call_2bedf3972d3e4d6a89b738d3", "vision_analyze", QUESTION, look, multimodal(LOADED, crop_png), CROP, 176),
        (frame("agent.step", {"iteration": 3}), 4),
        *said(closing, OPENING),
        (frame("message.complete"), 4),
        (rows[kinds.index("message.complete") + 1], 4),
    ]

    out, at, seq = [header], 0, 0
    for row, gap in story:
        at += gap
        row["at"] = at
        if "push" in row:
            seq += 1
            row["push"]["params"]["seq"] = seq
        out.append(row)

    began = stored["stored"][0]["timestamp"]
    wrapped = lambda name, args: {"calls": [{"name": name, "arguments": args}]}
    stored["at"] = at + 4
    stored["stored"] = [
        {"role": "user", "text": REQUEST, "timestamp": began, "row_id": 1},
        {"role": "assistant", "text": OPENING, "timestamp": round(began + 0.000001, 6), "row_id": 2},
        # A stored row keeps the tool-search wrapper and no result, as `session.resume` sent it.
        {"role": "tool", "name": "tool_call", "context": "Computer Use", "tool_call_id": "call_9a1c4d5a7059445fb12bf341", "args": wrapped("computer_use", capture), "timestamp": round(began + 0.5, 6)},
        {"role": "tool", "name": "vision_analyze", "context": QUESTION, "tool_call_id": "call_2bedf3972d3e4d6a89b738d3", "timestamp": round(began + 0.7, 6)},
        {"role": "assistant", "text": closing.lstrip("\n"), "timestamp": round(began + at / 1000, 6), "row_id": 5},
    ]
    stamp = lambda row: {"role": row["role"], "content": row["text"], "timestamp": row["timestamp"]}
    header["messages"] = {header["sessionId"]: [
        stamp(stored["stored"][0]),
        stamp(stored["stored"][1]),
        {"role": "tool", "tool_name": "computer_use", "tool_call_id": "call_9a1c4d5a7059445fb12bf341", "content": f"{SUMMARY}\n[screenshot]", "timestamp": stored["stored"][2]["timestamp"]},
        {"role": "tool", "tool_name": "vision_analyze", "tool_call_id": "call_2bedf3972d3e4d6a89b738d3", "content": f"{LOADED}\n[screenshot]", "timestamp": stored["stored"][3]["timestamp"]},
        stamp(stored["stored"][4]),
    ]}
    complete = next(row for row in out if row.get("push", {}).get("params", {}).get("type") == "message.complete")
    complete["push"]["params"]["payload"]["persisted_turn"].update(row_ids=[1, 2, 3, 4, 5], final_assistant_row_id=5)
    out.append(stored)
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in out)


if __name__ == "__main__":
    source = (HERE / "images.jsonl").read_text().splitlines()
    stale = []
    for name, shown in (("computer-capture.jsonl", SHOT), ("computer-unproduced.jsonl", OTHER)):
        built, target = build(source, shown), HERE / name
        if sys.argv[1:] != ["--check"]:
            target.write_text(built)
        elif not (target.exists() and target.read_text() == built):
            stale.append(name)
    if sys.argv[1:] == ["--check"]:
        print(f"FAIL: {', '.join(stale)} stale; run this script without --check" if stale else "PASS: both fixtures are what this script writes")
        sys.exit(1 if stale else 0)
