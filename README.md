# quiet-agents

Every time a background subagent stops, even just to say "Waiting.", Claude Code starts a new turn in your chat and Claude reads the whole conversation again. quiet-agents drops repeats and delivers the other reports together.

With a hundred subagents, thousands of turns that say nothing new can eat through your usage limit.

## Install

Type this in Claude Code.

```
/plugin install quiet-agents --marketplace larstalian/quiet-agents
```

The only option is how many minutes a report can wait. The default is 5.

## Which reports wait

If an agent repeats what it last said, quiet-agents drops the report. Other reports wait while other agents work, up to 5 minutes by default. Claude gets one message with the newest report from each agent. Waiting reports are also saved to disk.

Your messages, reports from failed agents, results from finished background commands and the last working agent's report arrive right away. They bring along any waiting reports.

Claude Code prints a grey "Prompt dropped by a hook" line for each report held back or dropped. Subagents that start their own subagents still wake each other.

## What it would have saved me

I replayed a day of my own transcripts through these rules, about 20 sessions and 180 subagents. Agents started 8,142 turns in my chats. With quiet-agents it would have been 445. In the busiest session, 6,310 would have become about a dozen.

My chats would have used about 55% of what they did. The subagents themselves used over five times as much as my chats, so that's about 7% overall. These are estimates with tokens weighted by API price.

## A separate Claude Code setting

If a subagent waits longer than 5 minutes, it pays to send its whole context again. That's how long its prompt cache lasts. To [extend it to an hour](https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself), add this to `~/.claude/settings.json`.

```json
"subagentPromptCacheTtl": "1h"
```

That would have saved about another 10% of all usage that day. It costs more if your subagents never wait.

## Compatibility

This plugin is new. I tested it with Claude Code 2.1.358 on macOS.

MIT license.
