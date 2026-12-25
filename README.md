# quiet-agents

Every time a background subagent stops, even just to say "Waiting.", Claude Code starts a new turn in your chat and Claude reads the whole conversation again. quiet-agents drops repeats and delivers the other reports together.

With a hundred subagents, thousands of turns that say nothing new can eat through your usage limit.

## Install

Type this in Claude Code.

```
/plugin install quiet-agents --marketplace larstalian/quiet-agents
```

There's nothing to set.

## Is it worth it for you?

The numbers below come from my transcripts. You may work differently. To find out before you install, paste this into Claude or another coding agent.

```
Clone https://github.com/larstalian/quiet-agents to a temporary folder, read skills/tune/SKILL.md in it and follow it.
```

A script replays your transcripts on your own computer, prints only counts and percentages and sends nothing anywhere. The agent tells you what's worth it for you and changes nothing without asking. It may tell you the plugin isn't worth installing.

If you've already installed it, type `/quiet-agents:tune`. You can also run the script by hand with `python3 skills/tune/replay.py`.

## Which reports wait

If an agent repeats what it last said, quiet-agents drops the report. Other reports wait while other agents work, until 4 minutes after Claude's last turn. That's just before the shortest prompt cache runs out, so reading the conversation again stays cheap. Claude gets one message with the newest report from each agent. Waiting reports are also saved to disk.

Your messages, reports from failed agents, results from finished background commands and the last working agent's report arrive right away. They bring along any waiting reports.

Claude Code prints a grey "Prompt dropped by a hook" line for each report held back or dropped. Subagents that start their own subagents still wake each other.

## What it would have saved me

I replayed a week of my own transcripts through these rules, 360 sessions and 2,358 subagents. Agents woke my main chats 14,612 times. With quiet-agents it would have been 2,091.

That would have cut my main chats' usage by about 17%. The subagents themselves accounted for 84% of my usage, so that's about 3% overall. On my heaviest day it was about 6%. These are estimates with tokens weighted by API price.

## A separate Claude Code setting

If a subagent waits longer than 5 minutes, it pays to send its whole context again. That's how long its prompt cache lasts. To [extend it to an hour](https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself), add this to `~/.claude/settings.json`.

```json
"subagentPromptCacheTtl": "1h"
```

That would have saved about 9% of all my usage that week and 16% on my heaviest day. For me the setting is worth more than the plugin. It costs more if your subagents never wait.

## Compatibility

This plugin is new. I tested it with Claude Code 2.1.358 on macOS.

MIT license.