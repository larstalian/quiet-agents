# quiet-agents

Running a lot of subagents in Claude Code can eat through your usage limit. Much of it goes on Claude reading the same conversation again or saving another copy to read later. Here's how to find out where your tokens go and what you can do about it.

## Start here

Paste this into Claude or another coding agent.

```
Clone https://github.com/larstalian/quiet-agents to a temporary folder, read skills/tune/SKILL.md in it and follow it.
```

A script replays your transcripts on your own computer, prints only counts and percentages and sends nothing anywhere. The agent tells you what's worth changing for the way you work and asks before changing anything. It may tell you nothing is worth changing.

By hand, run `python3 skills/tune/replay.py`. With the plugin installed, type `/quiet-agents:tune`.

## What it looks at

Settings go in `~/.claude/settings.json`.

### What saves without changing the work

| What | How to turn it on | What it would have saved me |
| --- | --- | --- |
| Subagents keep their prompt cache for an hour instead of 5 minutes. It costs more if your subagents never wait. | `"subagentPromptCacheTtl": "1h"` | 9% |
| quiet-agents | [Install the plugin](#the-plugin) | 3% |

### What saves if you give something up

| What | How to turn it on | What it would have saved me |
| --- | --- | --- |
| Shorter conversations. Claude summarises sooner and forgets details. | `"autoCompactWindow": 300000` | Re-reading the part beyond 300,000 tokens took 12%. The real saving is smaller. |
| Subagents on a cheaper model. You give up the stronger model. | `model: sonnet` in an agent's file | Up to 46% if every subagent ran on Sonnet 5.6 and used the same number of tokens. |

These are estimates from one week of my own transcripts, 364 sessions and 2,372 subagents, with tokens at API prices. The savings overlap, so they don't add up. Yours will differ, which is why the check comes first.

## The plugin

Every time a background subagent stops, even just to say "Waiting.", Claude Code starts a new turn in your chat and Claude reads the whole conversation again. quiet-agents drops repeats and delivers the other reports together.

Type this in Claude Code.

```
/plugin install quiet-agents --marketplace larstalian/quiet-agents
```

There's nothing to set.

If an agent repeats what it last said, quiet-agents drops the report. Other reports wait while other agents work, until 4 minutes after Claude's last turn. That's just before the shortest prompt cache runs out, so reading the conversation again stays cheap. Claude gets one message with the newest report from each agent. Waiting reports are also saved to disk.

Your messages, reports from failed agents, results from finished background commands and the last working agent's report arrive right away. They bring along any waiting reports.

Claude Code prints a grey "Prompt dropped by a hook" line for each report held back or dropped. Subagents that start their own subagents still wake each other.

That week, agents woke my main chats 14,716 times. With quiet-agents it would have been 2,098.

## Compatibility

This plugin is new. I tested it with Claude Code 2.1.358 on macOS. The prompt cache settings need Claude Code 2.1.242 or later.

MIT license.