"""Write fixtures/errand-failed.jsonl: errand.jsonl with its last turn ending as a failed turn.

Run with any Python 3:  python3 fixtures/make_failed_errand_fixture.py

The last `message.complete` becomes what Hermes sends for a provider package that is not installed: `status: "error"`,
`error_surface.code: "auth_permanent"` (agent/error_surface.py), and the cause in `text` behind the warning sign the
canonical route adds (gateway/run_turn_runner.py:1570, locales/en.yaml:629). The turn staged no history, so the frame
carries no `persisted_turn` (gateway/session_settlement_recovery.py:40-92).
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
CAUSE = (
    "Provider 'anthropic' needs the Python package 'anthropic', which is not installed in this Hermes.\n"
    "Install it with: uv pip install 'hermes-agent[anthropic]'\n"
    "Then restart the gateway: hermes gateway restart"
)

lines = (HERE / "errand.jsonl").read_text().splitlines()
last = max(i for i, line in enumerate(lines) if '"message.complete"' in line)
frame = json.loads(lines[last])
payload = frame["push"]["params"]["payload"]
payload.update(
    text="⚠️ " + CAUSE,
    content="⚠️ " + CAUSE,
    outcome="failed",
    status="error",
    error_surface={"layer": "auth", "code": "auth_permanent", "retryable": False},
)
payload.pop("persisted_turn", None)
lines[last] = json.dumps(frame, ensure_ascii=False)
(HERE / "errand-failed.jsonl").write_text("\n".join(lines) + "\n")
