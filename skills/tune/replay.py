#!/usr/bin/env python3
"""Where do your Claude Code tokens go, and what would quiet-agents and a few settings have saved you?

Reads your own Claude Code transcripts and replays them. Nothing is changed or sent anywhere, and
only counts and percentages are printed: no text, names or paths.

    python3 replay.py [--days 7] [--more] [--json]
"""
import argparse, glob, json, os, re, sys, time
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone

WAIT, UPDATES_WAIT, READ_WITHIN = 4 * 60, 55 * 60, 5 * 60  # as in hooks/register.tsx
PAUSES = "is waiting on its own background work"
# Dollars per million tokens: input, output, and what a cache read costs of the input price.
# From https://platform.claude.com/docs/en/about-claude/pricing on 2026-12-25; the first match counts.
PRICES = (
    ("fable-5-2", 8, 40, .025), ("mythos-5-2", 8, 40, .025), ("fable-5-1", 10, 50, .025), ("mythos-5-1", 10, 50, .025),
    ("fable", 10, 50, .1), ("mythos", 10, 50, .1), ("opus-5-6", 4, 20, .05), ("opus-5-5", 4, 20, .05), ("opus", 5, 25, .1),
    ("sonnet-5-6", 2, 10, .05), ("sonnet-5-5", 2, 10, .05), ("sonnet-5", 2, 10, .1), ("sonnet", 3, 15, .1),
    ("haiku-5-5", .1, .5, .1), ("haiku", 1, 5, .1),
)


def price(model, prompt):
    for name, i, o, read in PRICES:
        if name in model:
            k = 5 if name == "haiku-5-5" and prompt > 100_000 else 1
            return i * k, o * k, read
    return 5, 25, .1


def cost(c, read=None, w5=None, w1=None):
    _, _, model, r, a, b, new, out = c
    i, o, k = price(model, r + a + b + new)
    r, a, b = r if read is None else read, a if w5 is None else w5, b if w1 is None else w1
    return (r * k * i + a * 1.25 * i + b * 2 * i + new * i + out * o) / 1e6


def when(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def tag(text, name):
    m = re.search(f"<{name}>(.*?)</{name}>", text, re.S)
    return m[1] if m else ""


def load(job):
    """One transcript, in order: a 'call', a 'note' (an agent's report), an 'other' prompt; and what starts no turn: 'mid' (a
    report during one), 'read' (another agent's message), 'child' (an agent started)."""
    path, since, is_sub = job
    items, at = [], {}
    try:
        lines = open(path, errors="replace")
    except OSError:
        return is_sub, []
    for line in lines:
        is_call = '"type":"assistant"' in line
        if not is_call and '"type":"user"' not in line and '"queued_command"' not in line:
            continue
        try:
            d = json.loads(line)
            t = d.get("timestamp") or ""
            if t < since or d.get("type") not in ("user", "assistant", "attachment") or (d.get("isSidechain") and not is_sub):
                continue
            m = d.get("message") or {}
            if d["type"] == "assistant":
                u = m.get("usage") or {}
                if not m.get("id") or m.get("model") == "<synthetic>":
                    continue
                split = u.get("cache_creation") or {}
                w1 = split.get("ephemeral_1h_input_tokens") or 0
                w5 = (u.get("cache_creation_input_tokens") or 0) - w1
                call = ["call", when(t), m.get("model") or "", u.get("cache_read_input_tokens") or 0, w5, w1, u.get("input_tokens") or 0, u.get("output_tokens") or 0, m["id"], [], False]
                if m["id"] in at:  # one answer is several lines; the last one has all it wrote
                    old = items[at[m["id"]]]
                    old[7] = max(old[7], call[7])
                else:
                    at[m["id"]] = len(items)
                    items.append(call)
                for b in m.get("content") or []:
                    if isinstance(b, dict) and b.get("type") == "tool_use":
                        call = items[at[m["id"]]]
                        call[10] = True
                        if b.get("name") == "SendMessage":
                            call[9].append(str((b.get("input") or {}).get("to")))
                continue
            mid = d["type"] == "attachment"
            c = (d.get("attachment") or {}).get("prompt") if mid else m.get("content")
            if isinstance(c, list):
                if any(isinstance(b, dict) and b.get("type") == "tool_result" for b in c):
                    done = d.get("toolUseResult")
                    if isinstance(done, dict) and done.get("status") == "async_launched":
                        items.append(["child", when(t), done.get("agentId")])
                    continue
                c = " ".join(b.get("text", "") for b in c if isinstance(b, dict))
            c = c or ""
            for sender in re.findall('<agent-message from="(.*?)"', c[:3000]):
                items.append(["read", when(t), sender])
            for part in c.split("<task-notification>")[1:] if "<task-notification>" in c[:3000] else [c]:  # several can come in one row
                summary = tag(part, "summary") if part is not c else ""
                if summary.startswith('Agent "'):
                    items.append(["mid" if mid else "note", when(t), tag(part, "task-id"), summary.split('" ')[-1], tag(part, "status"), hash(tag(part, "result"))])
                elif not mid:
                    items.append(["other", when(t), bool(summary)])
        except (ValueError, TypeError, AttributeError):
            continue
    return is_sub, items


def turns(items):
    """What started each turn, and its calls."""
    out = []
    for x in items:
        if x[0] == "call":
            if out:
                out[-1][1].append(x)
        elif x[0] not in ("note", "other"):
            continue
        elif out and not out[-1][1]:
            out[-1][0].append(x)
        else:
            out.append(([x], []))
    return [t for t in out if t[1]]


def asking(c, is_gone=False):
    """What one request takes to read the conversation again and answer. One that's gone saves that, but not the words that
    started work: the work is still done, only later. What it wrote to the cache is written by the next one."""
    i, o, k = price(c[2], sum(c[3:7]))
    return (sum(c[3:6]) * k * i + (0 if is_gone and c[10] else c[7] * o)) / 1e6


def quiet(ts):
    """The plugin's rules over one main thread: wake-ups before and after, dollars saved, and each report's wait."""
    last = {}
    for starts, _ in ts:
        for s in starts:
            if s[0] == "note":
                last[s[2]] = s[1]
    said, held, due, one = {}, {}, None, 0
    end = ts[0][0][0][1] if ts else 0  # of the last turn there would have been
    was = now = 0
    saved = 0.0
    waits = []

    def deliver(t):
        nonlocal due
        waits.extend(t - a for a, is_update in held.values() if not is_update)
        held.clear()
        due = None

    for starts, calls in ts:
        if due is not None and starts[0][1] >= due:
            now, saved = now + 1, saved - asking(one)
            end = due
            deliver(due)
        only_agents, wakes = all(s[0] == "note" for s in starts), False
        for s in starts:
            if s[0] != "note":
                wakes = True
                continue
            _, t, task, how, status, result = s
            if how.startswith("is working again: "):
                continue
            if status not in ("", "completed"):
                wakes = True
                continue
            if how == PAUSES and said.get(task) == result:
                continue
            said[task] = result
            others = any(k != task and v > t for k, v in last.items())  # still at work
            if others and (how == PAUSES or t < end + WAIT):
                held.setdefault((task, result), (t, how == PAUSES))
                by = end + WAIT if how != PAUSES else end + UPDATES_WAIT if t < end + UPDATES_WAIT else t + UPDATES_WAIT
                due = by if due is None else min(due, by)
            else:
                held.pop((task, result), None)
                wakes = True
        was += only_agents
        one = calls[0]
        if wakes:
            deliver(starts[-1][1])
            end = calls[-1][1]
            now += only_agents
        else:
            saved += asking(one, True)
    if due is not None:
        now, saved = now + 1, saved - asking(one)
        deliver(due)
    return was, now, saved, waits


def between(items, me, reads):
    """The plugin's rule between subagents: whoever writes to an agent is woken by one answer. What that agent says after it,
    while it waits on its own work, comes with the reader's next turn, or in one go 5 minutes after the first.
    reads: when an agent read a message, by (who wrote it, who read it). Wake-ups before and after, and dollars saved."""
    children, sent, answered, starts = set(), {}, set(), []
    was = now = 0
    saved, since, one, is_new = 0.0, None, None, True
    for x in items:
        if x[0] == "child":
            children.add(x[2])
        elif x[0] == "call":
            if starts:  # a turn begins
                if since is not None and x[1] >= since + READ_WITHIN:
                    now, saved, since = now + 1, saved - asking(one), None
                was += None not in starts
                if starts == [True]:  # several at once are let through
                    saved += asking(x, True)
                    since, one = since or x[1], x
                else:
                    now += None not in starts
                    since = None
                starts = []
            for to in x[9]:
                if not re.fullmatch("a[0-9a-f]{8,}", to):  # by a name, it could be any of them
                    answered.clear()
                answered.discard(to)
                sent[to] = x[1]
        elif x[0] == "other":
            starts.append(None)
        elif x[0] in ("note", "mid"):
            if x[0] == "note":
                starts.append(x[3] == PAUSES and x[4] in ("", "completed") and x[2] in answered and x[2] not in children)
            if any(sent.get(x[2], x[1] + 1) <= t <= x[1] for t in reads.get((me, x[2]), ())):
                answered.add(x[2])
    if since is not None:
        now, saved = now + 1, saved - asking(one)
    return was, now, saved


def lifetimes(calls):
    """What these calls cost with a 5-minute cache, and with a 1-hour one."""
    five = hour = 0.0
    prev = None
    for c in (c[:8] for c in calls):
        _, t, _, r, a, b, new, out = c
        w, r5, w5, r1, w1 = a + b, r, a + b, r, a + b
        if prev:
            gap, size = t - prev[0], prev[1]
            same = r + w + new >= .9 * size  # not compacted since
            if 300 <= gap < 3600 and same:
                back = min(size, r + w)
                r5, w5, r1, w1 = min(r, r + w - back), max(w, back), max(r, back), min(w, r + w - back)
        five += cost(c, r5, w5, 0)
        hour += cost(c, r1, 0, w1)
        prev = (t, r + w + new)
    return five, hour


def spending(calls, sub_calls):
    """Shares of all usage: what it's spent on, long conversations, and subagents on Sonnet."""
    total = write = read = said = sonnet = 0.0
    beyond = {200_000: 0.0, 300_000: 0.0, 500_000: 0.0}
    for c in (c[:8] for c in calls):
        _, _, model, r, a, b, new, out = c
        size = r + a + b + new
        i, o, k = price(model, size)
        total += cost(c)
        read += r * k * i / 1e6
        write += (a * 1.25 + b * 2) * i / 1e6
        said += out * o / 1e6
        for n in beyond:
            beyond[n] += r * k * i / 1e6 * max(0, size - n) / (size or 1)
    for c in (c[:8] for c in sub_calls):
        sonnet += max(0, cost(c) - cost([c[0], c[1], "sonnet-5-6", *c[3:]]))
    total = total or 1
    return {"reading_again": read / total, "writing_cache": write / total, "answers": said / total,
            "reading_beyond": {n: x / total for n, x in beyond.items()}, "subagents_on_sonnet_saves": sonnet / total}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--days", type=float, default=7)
    p.add_argument("--more", action="store_true", help="also what would save more but change the work")
    p.add_argument("--json", action="store_true", help="the numbers, for a program")
    p.add_argument("--until", help=argparse.SUPPRESS)
    p.add_argument("--projects", default=os.path.join(os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude"), "projects"), help=argparse.SUPPRESS)
    a = p.parse_args()
    end = when(a.until) if a.until else time.time()
    start = end - a.days * 86400
    since = datetime.fromtimestamp(start, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
    jobs = []
    for f in glob.glob(os.path.join(a.projects, "*", "**", "*.jsonl"), recursive=True):
        try:
            if os.path.getmtime(f) >= start:
                jobs.append((os.path.getmtime(f), (f, since, "subagents" in f.split(os.sep))))
        except OSError:
            pass
    seen, mains, subs, names = set(), [], [], []
    jobs = [j for _, j in sorted(jobs)]
    with ProcessPoolExecutor(min(4, os.cpu_count() or 1)) as pool:
        for (path, *_), (is_sub, items) in zip(jobs, pool.map(load, jobs)):
            # A resumed or forked session repeats what was said before it.
            items = [x for x in items if x[1] < end and (x[0] != "call" or not (x[8] in seen or seen.add(x[8])))]
            if any(x[0] == "call" for x in items):
                (subs if is_sub else mains).append(items)
                names += [os.path.basename(path)[6:-6]] if is_sub else []
    if not mains:
        sys.exit("No transcripts found for that time. Try more --days.")
    calls = lambda group: [[x for x in items if x[0] == "call"] for items in group]
    spent = lambda group: sum(cost(c[:8]) for cs in calls(group) for c in cs)
    main_cost, sub_cost = spent(mains), spent(subs)
    total = (main_cost + sub_cost) or 1
    r = {"days": a.days, "sessions": len(mains), "subagents": len(subs), "subagents_share": sub_cost / total, "cache": {}}
    q = [quiet(turns(m)) for m in mains]
    waits = sorted(w for x in q for w in x[3])
    saved = sum(x[2] for x in q)
    r["plugin"] = {"woken": sum(x[0] for x in q), "woken_with_it": sum(x[1] for x in q), "saves": saved / total, "saves_of_main": saved / (main_cost or 1),
                   "median_wait_minutes": waits[len(waits) // 2] / 60 if waits else 0}
    for name, group, now in (("main", mains, main_cost), ("subagents", subs, sub_cost)):
        both = [lifetimes(cs) for cs in calls(group)]
        wrote = sum(c[4] + c[5] for cs in calls(group) for c in cs) or 1
        r["cache"][name] = {"hour_now": sum(c[5] for cs in calls(group) for c in cs) / wrote,
                            "5m_saves": (now - sum(b[0] for b in both)) / total, "1h_saves": (now - sum(b[1] for b in both)) / total}
    reads = {}
    for me, items in zip(names, subs):
        for x in items:
            if x[0] == "read":
                reads.setdefault((x[2], me), []).append(x[1])
    b = [between(items, me, reads) for me, items in zip(names, subs)]
    r["between_subagents"] = {"woken": sum(x[0] for x in b), "woken_with_it": sum(x[1] for x in b), "saves_with_1h": sum(x[2] for x in b) / total}
    has_hour = r["cache"]["subagents"]["hour_now"] > .5  # what they still wrote again, the hour didn't prevent
    r["hour_and_between_save"] = (0 if has_hour else r["cache"]["subagents"]["1h_saves"]) + r["between_subagents"]["saves_with_1h"]
    r["together"] = r["plugin"]["saves"] + max(0, r["hour_and_between_save"])  # without the hour, if that costs more than it saves
    flat = lambda group: [c for cs in calls(group) for c in cs]
    r["spent_on"] = spending(flat(mains) + flat(subs), flat(subs))
    if a.json:
        return print(json.dumps(r, indent=1))
    pc = lambda x: f"{x:.0%}" if abs(x) >= .1 or x == 0 else f"{x:.1%}"
    print(f"Last {a.days:g} days: {r['sessions']} sessions and {r['subagents']} subagents, which were {pc(r['subagents_share'])} of your usage.")
    x = r["spent_on"]
    print(f"It went on writing the prompt cache ({pc(x['writing_cache'])}), reading conversations again ({pc(x['reading_again'])}) and answers ({pc(x['answers'])}).")
    print("Usage is tokens at API prices. These are estimates.\n")
    x = r["plugin"]
    print(f"quiet-agents: agents woke your main threads {x['woken']:,} times; with it, {x['woken_with_it']:,}.")
    print(f"  saves {pc(x['saves'])} of all usage, {pc(x['saves_of_main'])} of main threads; a report that waits, waits {x['median_wait_minutes']:.1f} min (median)")
    x = r["between_subagents"]
    print(f"  and between subagents, which need the 1h cache below for it: {x['woken']:,} wake-ups become {x['woken_with_it']:,}, saves {pc(x['saves_with_1h'])}")
    print("\nPrompt cache lifetime, change in all usage (minus: costs more):")
    for name, key in (("subagents", "subagentPromptCacheTtl"), ("main", "promptCacheTtl")):
        x = r["cache"][name]
        now = "1h" if x["hour_now"] > .5 else "5m"
        print(f"  {key:24}" + "".join(f"   {t}: {'as now' if t == now else pc(x[t + '_saves']):>6}" for t in ("5m", "1h")))
    x = r["hour_and_between_save"]
    print(f"\nTogether: the plugin{' and the 1h cache for subagents' if x > 0 and not has_hour else ''} would save {pc(r['together'])} of all usage.")
    if x < 0:
        print(f"  The 1h cache for subagents is left out: with the plugin's part between them, it would cost {pc(-x)} more.")
    if not a.more:
        return
    x = r["spent_on"]
    print("\nSaves more, but changes the work:")
    print("  long conversations (autoCompactWindow): reading again what lies beyond " + ", ".join(f"{n // 1000}k tokens took {pc(v)}" for n, v in x["reading_beyond"].items()))
    print(f"  subagents on a cheaper model: the same tokens on Sonnet 5.6 would have saved {pc(x['subagents_on_sonnet_saves'])}")


if __name__ == "__main__":
    main()
