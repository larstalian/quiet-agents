![A flock of swifts narrows to a single stream across a red sun above a mountain lake.](.github/banner.webp)

# quiet-agents

Running a lot of subagents in Claude Code can eat through your usage limit. Much of it goes on Claude reading the same conversation again and again. This cuts that: 27% of one day and 13% of my whole week, with the same models doing the same work.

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

In one day, agents woke Claude about 6,400 times in one session. With quiet-agents it would have been 68.

Across everything I ran, light sessions too, I would have used 27% less that day and 13% less over the week. Without my busiest session, it would have been 6 to 9% over the week.

More than half of it comes from one setting that tune found, the rest from the plugin. Subagents lose their prompt cache after 5 minutes, so one that waits for a build pays for its whole context again. `"subagentPromptCacheTtl": "1h"` fixes it.

These are estimates from replaying my transcripts, checked against a day with everything on: the setting saved 94% of what the replay had promised, and the numbers here allow for that. Yours will differ, so to check before you install, paste this to Claude:

```
Clone https://github.com/larstalian/quiet-agents to a temporary folder, read skills/tune/SKILL.md in it and follow it.
```

## Good to know

- Messages always get through right away, yours and your agents'. So do failed agents and the last one still working.
- While several agents are at work, an update from one that isn't done yet doesn't wake Claude. It's in the conversation, and Claude reads it on its next turn, an hour later at most.
- Reports of finished agents wait 4 minutes at most, so that Claude reads several at once.
- If nothing else has woken Claude by then, the plugin does, and if that can't reach Claude, for example at your usage limit, it tries again. You see it as: "3 agent reports have come in. Time to read them."
- An agent that messages another gets its answer right away. What the other says after that, while it's still working, waits for the first one's next turn, 5 minutes at most. This needs the 1-hour cache for subagents.
- A line above the prompt says how many finished agents are waiting. Updates aren't shown in the terminal; Ctrl+O shows them.
- With `claude -p` nothing waits.
- Tested with Claude Code 2.1.358 on macOS.

## Saving even more

A cheaper model for your subagents, or shorter conversations, saves more but changes the results. quiet-agents does neither. If you want to look at it anyway, ask tune.

MIT
