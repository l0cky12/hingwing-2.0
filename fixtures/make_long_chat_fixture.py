"""Write fixtures/profiles/long-chat.json and long-chat-fails.json: chats.json with one more Research chat, "Field notes"
(local-0110), the newest. It holds 230 turns (460 rows) and resumes with its newest 40 rows, so `session.transcript`
pages the rest back in three reads of 200 rows. In long-chat-fails.json the second of those reads fails once.
All text is invented filler.

Run with any Python 3:  python3 fixtures/make_long_chat_fixture.py
"""
import json
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent / "profiles"
TURNS = 230
SHOWN = 40
FAILURE = "database is locked"

WORDS = (
    "heron reed tide marsh lantern copper harbor meadow quarry orchard signal pocket ribbon timber canvas marble "
    "anchor beacon cellar falcon glacier hollow island jasper kettle lagoon mortar nickel oyster pebble quiver rafter"
).split()


def sentence(rng):
    words = [rng.choice(WORDS) for _ in range(rng.randint(8, 18))]
    return " ".join(words).capitalize() + "."


def reply(rng, n):
    paragraphs = [f"Field note {n}. " + " ".join(sentence(rng) for _ in range(rng.randint(1, 3)))]
    paragraphs += [" ".join(sentence(rng) for _ in range(rng.randint(2, 4))) for _ in range(rng.randint(0, 2))]
    return "\n\n".join(paragraphs)


def chat(transcript_error=None):
    rng = random.Random(474)
    rows = []
    for n in range(1, TURNS + 1):
        rows.append({"role": "user", "text": f"Read me field note {n}."})
        rows.append({"role": "assistant", "text": reply(rng, n)})
    seed = {"id": "local-0110", "title": "Field notes", "last_active": 1795251000, "rows": rows, "shown": SHOWN}
    if transcript_error is not None:
        seed["transcript_error"] = transcript_error
    return seed


def write(name, seed):
    base = json.loads((HERE / "chats.json").read_text())
    base["chats"]["research"] = [seed, *base["chats"]["research"]]
    (HERE / name).write_text(json.dumps(base, indent=1) + "\n")


write("long-chat.json", chat())
write("long-chat-fails.json", chat({"call": 2, "message": FAILURE}))
