"""python3 tests/replay_test.py: the replay against sums done by hand."""
import json, os, subprocess, sys, tempfile
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
T0 = datetime.now(timezone.utc) - timedelta(hours=5)
at = lambda s: (T0 + timedelta(seconds=s)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
n = 0


def call(s, read=0, w5=0, w1=0, out=0, sub=False, id=None):
    global n
    n += 1
    u = {"cache_read_input_tokens": read, "cache_creation_input_tokens": w5 + w1, "cache_creation": {"ephemeral_5m_input_tokens": w5, "ephemeral_1h_input_tokens": w1}, "input_tokens": 0, "output_tokens": out}
    return {"type": "assistant", "timestamp": at(s), "isSidechain": sub, "message": {"id": id or f"m{n}", "model": "claude-opus-5-6", "usage": u, "content": []}}


def user(s, text):
    return {"type": "user", "timestamp": at(s), "message": {"content": text}}


def note(s, task, how, result, status="completed"):
    return user(s, f'<task-notification>\n<task-id>{task}</task-id>\n<status>{status}</status>\n<summary>Agent "{task} job" {how}</summary>\n<result>{result}</result>\n</task-notification>')


def replay(main, sub=()):
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(f"{d}/p/s/subagents")
        for name, rows in (("p/s.jsonl", main), ("p/s/subagents/agent-a.jsonl", sub)):
            with open(f"{d}/{name}", "w") as f:
                f.writelines(json.dumps(r, separators=(",", ":")) + "\n" for r in rows)
        return json.loads(subprocess.run([sys.executable, f"{HERE}/../skills/tune/replay.py", "--json", "--days", "1", "--projects", d], capture_output=True, text=True, check=True).stdout)


near = lambda a, b: abs(a - b) < 1e-6
WAITS = "is waiting on its own background work"

# Reading 1M tokens on Opus 5.6 is $0.20. The person's turn and seven of agents' turns: $1.60.
M = 1_000_000
rows = [user(0, "go"), call(1, M)]                         # the wait ends at 241
rows += [note(100, "a", WAITS, "Waiting."), call(101, M)]  # news: waits for b
rows += [note(110, "a", WAITS, "Waiting."), call(111, M)]  # said already
rows += [note(120, "a", WAITS, "Waiting."), call(121, M)]  # said already
rows += [note(130, "b", "finished", "B"), call(131, M)]    # waits with it; both go at 241
rows += [note(400, "b", "failed", "x", "failed"), call(401, M)]  # at once
rows += [note(410, "b", "is working again: y", "", ""), call(411, M)]  # never news
rows += [note(900, "a", "finished", "A"), call(901, M)]    # the last one at work: at once
r = replay(rows)["plugin"]
assert (r["woken"], r["woken_with_it"]) == (7, 3), r
assert near(r["saves"], 4 / 8) and near(r["median_wait_minutes"], 141 / 60), r
# After a quiet spell the first report goes at once, though b still works.
r = replay([user(0, "go"), call(1, M), note(600, "a", "finished", "A"), call(601, M), note(700, "b", "finished", "B"), call(701, M)])["plugin"]
assert (r["woken"], r["woken_with_it"]) == (2, 2), r

# A subagent writes 1M ($5), waits 10 minutes, and writes it all again ($5). With an hour: $8 + $0.20.
r = replay([user(0, "go"), call(1)], [call(0, w5=M, sub=True), call(600, w5=M, sub=True)])
assert near(r["cache"]["subagents"]["1h_saves"], 1.8 / 10), r
assert near(r["cache"]["subagents"]["5m_saves"], 0), r
# One that never waits only pays more for the hour: $5 + $0.20 becomes $8 + $0.20.
r = replay([user(0, "go"), call(1)], [call(0, w5=M, sub=True), call(60, M, sub=True)])
assert near(r["cache"]["subagents"]["1h_saves"], -3 / 5.2), r
# On an hour already: 5 minutes would have written the second one again.
r = replay([user(0, "go"), call(1, w1=M), user(600, "more"), call(601, M)])
assert near(r["cache"]["main"]["5m_saves"], (8.2 - 10) / 8.2), r
# One answer over several lines, and a session that repeats another's, count once.
r = replay([user(0, "go"), call(1, M, id="x"), call(2, M, out=M, id="x")], [call(1, M, id="x", sub=True)])
assert r["subagents"] == 0 or near(r["subagents_share"], 0), r
# A 1M read on Opus is $0.20, a million written back $20; 800k of the read lies beyond 200k.
r = replay([user(0, "go"), call(1, M)], [call(1, M, out=M, sub=True)])["spent_on"]
assert near(r["answers"], 20 / 20.4) and near(r["reading_beyond"]["200000"], .32 / 20.4), r
assert near(r["subagents_on_sonnet_saves"], 10.1 / 20.4), r  # $20.20 becomes $10.10
print("ok")
