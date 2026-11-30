import importlib.util
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("make_math_fixture", HERE / "make_math_fixture.py")
math_fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(math_fixture)

REQUEST = "Which fixture pages should I read first?"
REPLY = """Start with [the first page](http://localhost:5173/a.html), then [the second page](http://localhost:5173/b.html) and [the third page](http://localhost:5173/c.html).

The old address, [a moved page](http://localhost:5173/to/%2Fb.html), forwards to the second one. Leave [a trap](http://localhost:5173/to/file%3A%2F%2F%2Fetc%2Fhostname) alone, and [a dead link](http://unreachable.invalid/) no longer answers."""

built = math_fixture.derive((HERE / "markdown.jsonl").read_text().splitlines(), REQUEST, REPLY)
target = HERE / "link-previews.jsonl"
if sys.argv[1:] == ["--check"]:
    same = target.exists() and target.read_text() == built
    print("PASS: link-previews.jsonl is what this script writes" if same else "FAIL: link-previews.jsonl is stale; run this script without --check")
    sys.exit(0 if same else 1)
target.write_text(built)
