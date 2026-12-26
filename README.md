# quiet-agents

Running a lot of subagents in Claude Code can eat through your usage limit. Much of it goes on Claude reading the same conversation again and again. This cuts that: up to 30% of my heaviest sessions and 12% of my whole week, with the same models doing the same work.

## Install

In Claude Code:

```
/plugin install quiet-agents --marketplace larstalian/quiet-agents
```

Then:

```
/quiet-agents:tune
```

## What it does

- **The plugin** stops background agents from waking Claude, and each other, every time one of them pauses. Their reports arrive together instead.
- **Tune** looks at your own transcripts, finds what's costing you, and suggests the settings that fit how you work. It runs on your computer and asks before changing anything.

## What it saves

On my busiest day, agents woke Claude 6,389 times in one session. With quiet-agents it would have been 68.

Two of my three heaviest sessions that day would have used 30% less, and the heaviest 23%. Across everything I ran, light sessions too, it was 22% that day and 12% over the week.

Part of that is the plugin. The bigger part is one setting that tune found: subagents lose their prompt cache after 5 minutes, so one that waits for a build pays for its whole context again. `"subagentPromptCacheTtl": "1h"` fixes it.

These are estimates from replaying my transcripts. Yours will differ, so to check before you install, paste this to Claude:

```
Clone https://github.com/larstalian/quiet-agents to a temporary folder, read skills/tune/SKILL.md in it and follow it.
```

## Good to know

- Messages always get through right away, yours and your agents'. So do failed agents and the last one still working. Other reports wait 4 minutes at most.
- An agent that messages another gets its answer right away. What the other says after that, while it's still working, waits for the first one's next turn, 5 minutes at most. This needs the 1-hour cache for subagents.
- Claude Code prints a grey "Prompt dropped by a hook" line for each report that waits, and a line above the prompt says how many are waiting.
- With `claude -p` nothing waits.
- Tested with Claude Code 2.1.358 on macOS.

## Saving even more

A cheaper model for your subagents, or shorter conversations, saves more but changes the results. quiet-agents does neither. If you want to look at it anyway, ask tune.

MIT
