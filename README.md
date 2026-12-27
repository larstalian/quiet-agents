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

- Messages always get through right away, yours and your agents'. So do failed agents and the last one still working. Other reports wait 4 minutes at most.
- An agent that messages another gets its answer right away. What the other says after that, while it's still working, waits for the first one's next turn, 5 minutes at most. This needs the 1-hour cache for subagents.
- A report that waits is in the conversation already. Claude reads it on its next turn, and a line above the prompt says how many are waiting. Pauses aren't shown in the terminal; Ctrl+O shows them.
- With `claude -p` nothing waits.
- Tested with Claude Code 2.1.358 on macOS.

## Saving even more

A cheaper model for your subagents, or shorter conversations, saves more but changes the results. quiet-agents does neither. If you want to look at it anyway, ask tune.

MIT
