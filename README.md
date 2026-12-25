# quiet-agents

Running a lot of subagents in Claude Code can eat through your usage limit. Much of it goes on Claude reading the same conversation again and again. This cuts that. Same models, same work.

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

- **The plugin** stops background agents from waking Claude every time one of them pauses. Their reports arrive together instead.
- **Tune** looks at your own transcripts, finds what's costing you, and suggests the settings that fit how you work. It runs on your computer and asks before changing anything.

## What it saves

For me it would have been about 12% in one week, and 22% on my heaviest day.

A quarter of that is the plugin. The rest is one setting that tune found: subagents lose their prompt cache after 5 minutes, so one that waits for a build pays for its whole context again. `"subagentPromptCacheTtl": "1h"` fixes it.

These are estimates from replaying my transcripts. Yours will differ, so to check before you install, paste this to Claude:

```
Clone https://github.com/larstalian/quiet-agents to a temporary folder, read skills/tune/SKILL.md in it and follow it.
```

## Good to know

- Your messages, failed agents and the last agent still working get through right away. Other reports wait 4 minutes at most.
- Claude Code prints a grey "Prompt dropped by a hook" line for each report that waits.
- Tested with Claude Code 2.1.358 on macOS.

## Saving even more

A cheaper model for your subagents, or shorter conversations, saves more but changes the results. quiet-agents does neither. If you want to look at it anyway, ask tune.

MIT
