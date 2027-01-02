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


def replay(main, sub=(), hub=()):
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(f"{d}/p/s/subagents")
        for name, rows in (("p/s.jsonl", main), ("p/s/subagents/agent-a0000000001.jsonl", sub), ("p/s/subagents/agent-a0000000002.jsonl", hub)):
            with open(f"{d}/{name}", "w") as f:
                f.writelines(json.dumps(r, separators=(",", ":")) + "\n" for r in rows)
        return json.loads(subprocess.run([sys.executable, f"{HERE}/../skills/tune/replay.py", "--json", "--days", "1", "--projects", d], capture_output=True, text=True, check=True).stdout)


near = lambda a, b: abs(a - b) < 1e-6
WAITS = "is waiting on its own background work"

# Reading 1M tokens on Opus 5.6 is $0.20. The person's turn and seven of agents' turns: $1.60.
M = 1_000_000
rows = [user(0, "go"), call(1, M)]                         # the wait ends at 241
rows += [note(100, "a", WAITS, "Waiting."), call(101, M)]  # an update: waits for the next turn
rows += [note(110, "a", WAITS, "Waiting."), call(111, M)]  # said already
rows += [note(120, "a", WAITS, "Waiting."), call(121, M)]  # said already
rows += [note(130, "b", "finished", "B"), call(131, M)]    # waits with it; both go at 241
rows += [note(400, "b", "failed", "x", "failed"), call(401, M)]  # at once
rows += [note(410, "b", "is working again: y", "", ""), call(411, M)]  # never news
rows += [note(900, "a", "finished", "A"), call(901, M)]    # the last one at work: at once
r = replay(rows)["plugin"]
assert (r["woken"], r["woken_with_it"]) == (7, 3), r
assert near(r["saves"], 4 / 8) and near(r["median_wait_minutes"], 111 / 60), r  # of finished ones
# An update waits for the person's turn, after a quiet spell too. When none comes, it's read after an hour.
r = replay([user(0, "go"), call(1, M), note(600, "a", WAITS, "1"), call(601, M), user(3000, "more"), call(3001, M), note(9000, "b", "finished", "B"), call(9001, M)])["plugin"]
assert (r["woken"], r["woken_with_it"]) == (2, 1), r
r = replay([user(0, "go"), call(1, M), note(600, "a", WAITS, "1"), call(601, M), user(5000, "more"), call(5001, M), note(9000, "b", "finished", "B"), call(9001, M)])["plugin"]
assert (r["woken"], r["woken_with_it"]) == (2, 2), r
# After a quiet spell the first finished one goes at once, though b still works.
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

# Between subagents. `W` writes to `H`, which reads it and then says four things while it waits on its own work.
W, H = "a0000000001", "a0000000002"
def uses(c, tool="Bash", **input):
    c["message"]["content"] = [{"type": "tool_use", "name": tool, "input": input}]
    return c
def rule(w, h=None):
    r = replay([user(0, "go"), call(1)], w, h or hub)
    return (r["between_subagents"]["woken"], r["between_subagents"]["woken_with_it"]), r["between_subagents"]["saves_with_1h"], r
S = lambda s, *a, **k: call(s, *a, sub=True, **k)
writes = lambda s, **k: uses(S(s, **k), "SendMessage", to=H)
letter = lambda s: user(s, f'<agent-message from="{W}">\nhi\n</agent-message>')
says = lambda s, words: note(s, H, WAITS, words)
hub = [letter(12), S(13)]

# The first is the answer. The next three wait, and are read in one go 5 minutes after the first of them: 3 reads less, 1 more.
four = [user(0, "job"), writes(10, w5=M), says(20, "1"), S(21, M), says(30, "2"), S(31, M), says(40, "3"), S(41, M), says(50, "4"), S(51, M)]
woken, saves, r = rule(four + [user(900, "x"), S(901, M)])
assert woken == (4, 2) and near(saves, .4 / 6), r
assert near(r["hour_and_between_save"], (.4 - 3) / 6) and near(r["together"], 0), r  # the hour costs $3 more here, so without it
# A turn of its own before that takes them along.
woken, saves, r = rule(four + [user(100, "x"), S(101, M)])
assert woken == (4, 1) and near(saves, .6 / 6), r
# An answer in words is saved with the reading. If it started work, that is still done, only later. A million words are $20.
two = [user(0, "job"), writes(10, w5=M), says(20, "1"), S(21, M), says(30, "2")]
assert near(rule(two + [S(31, M, out=M), user(100, "x"), S(101, M)])[1], 20.2 / 25.6)
assert near(rule(two + [uses(S(31, M, out=M)), S(32, M), user(100, "x"), S(101, M)])[1], .2 / 25.8)
# What it wrote to the cache, the next one writes instead of reading it: only the reading is saved, of all 2M.
assert near(rule(two + [S(31, M, w5=M), user(100, "x"), S(101, 2 * M)])[1], .4 / 10.8)
# Where the hour pays, it counts: written again after 10 minutes ($5), it's read ($0.20).
r = rule([user(0, "job"), writes(10, w5=M), says(20, "1"), S(21, M), says(30, "2"), S(31, M), user(631, "x"), S(632, w5=M)])[2]
assert near(r["hour_and_between_save"], (10.4 - 8.6) / 10.4) and near(r["together"], r["hour_and_between_save"]), r

# The hour already set: what was written again all the same isn't counted as something it would save.
r = replay([user(0, "x"), call(1, w1=M)], sub=[user(0, "x"), call(1, w1=M, sub=True), user(1200, "x"), call(1201, w1=M, sub=True)])
assert r["cache"]["subagents"]["1h_saves"] > .1 and near(r["together"], 0), r
# These wake it: words from before the message was read, the agent's end, one it started itself, the answer to a new message.
assert rule(four, [letter(5000), S(5001)])[0] == (4, 4)
assert rule(four[:6] + [note(40, H, "finished", "3"), S(41)])[0] == (3, 2)  # and it takes "2" along
child = {"type": "user", "timestamp": at(5), "toolUseResult": {"status": "async_launched", "agentId": H}, "message": {"content": [{"type": "tool_result"}]}}
assert rule([four[0], child] + four[1:])[0] == (4, 4)
assert rule(two[:4] + [writes(22), says(30, "2"), S(31), says(40, "3"), S(41)], hub + [letter(25), S(26)])[0] == (3, 3)
# Two at once are let through, in one row or in two.
both = says(30, "2")
both["message"]["content"] += "\n" + says(30, "3")["message"]["content"]
for rows in ([both], [says(30, "2"), says(30, "3")]):
    assert rule(two[:4] + rows + [S(31, M), user(100, "x"), S(101, M)])[0] == (2, 2), rows  # held, it would be (2, 1)
print("ok")
