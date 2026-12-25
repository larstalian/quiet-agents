# quiet-agents

If you run a lot of background subagents in Claude Code, every one that stops wakes your main thread. Each wake-up re-reads the whole conversation, and most of them say nothing new.

This plugin makes the reports wait for each other, so the main thread wakes once and gets them together.

## Install

In Claude Code:

```
/plugin install quiet-agents --marketplace larstalian/quiet-agents
```

That's it. There's one option: how many minutes a report may wait (5).

## What it does

- **Nothing new:** an agent that says the same as last time ("Waiting.") doesn't wake the main thread.
- **Reports** wait while other agents are still working, 5 minutes at most. Then they arrive together, the newest from each agent.
- **Right away, as before:** your own messages, failed agents, finished commands, and the last agent still working. They bring the waiting reports along.

Waiting reports are kept on disk too, in case Claude Code dies before they're delivered.

## How much it saves

I replayed one real day of mine through it: some 20 sessions, 180 subagents.

| | Before | With quiet-agents |
| --- | --- | --- |
| Times agents woke a main thread | 8,142 | 445 |
| What the main threads used | 100% | about 55% |

The worst session goes from 6,310 wake-ups to about a dozen. These are estimates from transcripts, with tokens weighted by API price.

That's the main threads only. My subagents used over five times as much as those, so it came to about 7% of everything. If yours are like that, change this too:

## Also worth setting

Subagents keep their prompt cache for 5 minutes. One that waits longer for a build pays to write its whole context again. In `~/.claude/settings.json`:

```json
"subagentPromptCacheTtl": "1h"
```

On the same day that's another 10% of everything. It costs more if your subagents never wait ([docs](https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself)).

## Good to know

- Subagents that start their own subagents still wake each other. Only the main thread is quiet so far.
- Claude Code prints a grey "Prompt dropped by a hook" line for each report that waits. Nothing is lost.
- It's new. Tested with Claude Code 2.1.358 on macOS.

MIT
