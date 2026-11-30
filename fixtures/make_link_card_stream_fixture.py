import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("make_math_fixture", HERE / "make_math_fixture.py")
math_fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(math_fixture)

REQUEST = "Where do the fixture docs start?"
STEPS = "\n".join(f"{n}. Read part {n} of the guide." for n in range(1, 31))
REPLY = f"""Skip [a broken redirect](http://localhost:5173/to/%0D%0Aevil).

The fixture docs begin here: http://localhost:5173/docs/guide.html and the parts below follow it.

{STEPS}"""
PAUSE_MS = 6000

# The reply streams in CHUNK-sized deltas. The stream stops for PAUSE_MS once the bare URL reads `/docs/`, so a card can
# show that page, and again once it reads `/docs/guide.html`, so a shot can catch the card while the reply still streams.
grown = REPLY.index("/docs/") + len("/docs/")
if grown % math_fixture.CHUNK != 0:
    sys.exit(f"the URL reads /docs/ at {grown}, not at a delta's end; pad the text before it")


def paused(built: str) -> str:
    rows = [json.loads(line) for line in built.splitlines()]
    deltas = [at for at, row in enumerate(rows) if row.get("push", {}).get("params", {}).get("type") == "message.delta"]
    for at, row in enumerate(rows):
        if at < deltas[0] or "at" not in row:
            continue
        offset = row["push"]["params"]["payload"]["offset"] if at in deltas else len(REPLY)
        stops = sum(offset >= cut for cut in (grown, grown + math_fixture.CHUNK))
        row["at"] += stops * PAUSE_MS
        for stored in row.get("stored", []):
            stored["timestamp"] = round(stored["timestamp"] + stops * PAUSE_MS / 1000, 6)
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)


built = paused(math_fixture.derive((HERE / "markdown.jsonl").read_text().splitlines(), REQUEST, REPLY))
target = HERE / "link-card-stream.jsonl"
if sys.argv[1:] == ["--check"]:
    same = target.exists() and target.read_text() == built
    print("PASS: link-card-stream.jsonl is what this script writes" if same else "FAIL: link-card-stream.jsonl is stale; run this script without --check")
    sys.exit(0 if same else 1)
target.write_text(built)
