"""Unlike panels.jsonl this is not a recording of Hermes's gateway. It is panels.jsonl's first turn, cut after the
turn's end, with the `process.list` read that turn's end makes answered by five processes instead of one: the
recorded docs server still running, and a test run that passed, a build that failed, a server stopped with
`process.kill`, and a deploy whose command Hermes cut at 200 characters (tools/process_registry.py). The rows keep
`process.list`'s recorded fields, so they go through the same parse as the recorded one. The output of each process
that exited by itself ends with the two lines Hermes's shell wrapper prints after a command, its pipeline's status
and the folder it ended in (tools/environments/base_session_env.py), which Hermes leaves in a background process's
output.
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = [json.loads(line) for line in (HERE / "panels.jsonl").read_text().splitlines()]
TARGET = HERE / "processes.jsonl"

FIRST_READ = next(index for index, row in enumerate(SOURCE) if row.get("reads", {}).get("process.list", {}).get("processes"))
RUNNING = SOURCE[FIRST_READ]["reads"]["process.list"]["processes"][0]
TURN_END = next(index for index, row in enumerate(SOURCE)
                if index > FIRST_READ and row.get("push", {}).get("params", {}).get("type") == "session.info")
STARTED = RUNNING["started_epoch"]

DEPLOY = ("cd /tmp/hermes-proto-work && docker compose -f docker-compose.prod.yml build --no-cache web worker && "
          "docker compose -f docker-compose.prod.yml up -d --remove-orphans web worker 2>&1 | tee /tmp/deploy.log && "
          "echo \"deployed at $(date -Iseconds)\"")[:200]
BUILD_TAIL = "".join(f"src/release/notes.ts({line},5): error TS2345: Argument of type 'string' is not assignable "
                     f"to parameter of type 'ReleaseDate'.\n" for line in range(12, 40, 2)) + \
    "\nFound 14 errors in the same file, starting at: src/release/notes.ts:12\n\n ELIFECYCLE  Command failed with exit code 1.\n"
DEPLOY_TAIL = "".join(f"#{step} CACHED\n" for step in range(20, 37)) + " Container web  Started\n Container worker  Started\n"


SHELL = "e8ceb5e238a0"


def wrapped(tail, code):
    return (f"{tail}\n__HERMES_PIPE_{SHELL}__{code}__HERMES_PIPE_{SHELL}__\n"
            f"\n__HERMES_CWD_{SHELL}__/tmp/hermes-proto-work__HERMES_CWD_{SHELL}__\n")


def ended(pid, command, code, why, ran_s, ago_s, tail):
    if why == "exited":
        tail = wrapped(tail, code)
    return {"session_id": pid, "command": command, "status": "exited", "exit_code": code,
            "started_epoch": STARTED - ago_s - ran_s, "exited_at": STARTED - ago_s, "completion_reason": why,
            "output_tail": tail}


PROCESSES = [
    RUNNING,
    ended("proc_2b7f0c1e9a44", "pnpm test", 0, "exited", 12.4, 40,
          " Test Files  14 passed (14)\n      Tests  212 passed (212)\n   Duration  12.31s\n"),
    ended("proc_6d03aa58b2f1", "pnpm --filter @release/notes build", 1, "exited", 137, 300, BUILD_TAIL),
    ended("proc_91c4e7d0f3a2", "python3 -m http.server 8080 --directory site", -15, "killed", 64, 500,
          "Serving HTTP on 0.0.0.0 port 8080 (http://0.0.0.0:8080/) ...\n"
          "127.0.0.1 - - [21/Nov/2026 10:14:02] \"GET / HTTP/1.1\" 200 -\n"),
    ended("proc_e5a8146c7d90", DEPLOY, 0, "exited", 184, 900, DEPLOY_TAIL),
]

rows = SOURCE[:TURN_END + 1]
rows[FIRST_READ] = {**SOURCE[FIRST_READ], "reads": {"process.list": {"processes": PROCESSES}}}
TARGET.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows))
print(f"wrote {TARGET.name}: {len(rows)} rows, {len(PROCESSES)} processes")
