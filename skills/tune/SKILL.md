---
name: tune
description: Check on the user's own Claude Code transcripts what quiet-agents and the prompt cache settings would save them, and suggest settings that fit how they work. Use when they ask whether quiet-agents is worth it, how many minutes reports should wait, or how to use less with many subagents.
---

# Fit quiet-agents to how this person works

The defaults come from one developer's transcripts. Someone who runs three subagents a day needs other settings than someone who runs a hundred, so measure first. Change nothing until they have said yes.

## 1. Measure

Run `replay.py`, which is beside this file. It needs Python 3 and nothing else.

```
python3 replay.py --days 7
```

It reads the transcripts in `~/.claude/projects`, sends nothing anywhere, changes nothing, and prints counts and percentages only. Don't open the transcripts yourself: the script has what you need. If it finds too little, try `--days 30`. If the last week was unusual for them, compare a few lengths.

The numbers are estimates: tokens at API prices, replayed by the plugin's rules. A subscription's limits may count differently.

## 2. Choose

**Is the plugin worth it?** Look at "saves of all usage". Under about 1%, tell them it isn't worth installing. That is a fine answer.

**How long may reports wait?** Take the shortest wait that is within half a percentage point of the best row. Longer only means they hear later.

**Subagents' prompt cache** (`subagentPromptCacheTtl`). Suggest `"1h"` if the 1h column is clearly above zero, 1% or more. If it is below zero, their subagents rarely wait and 5 minutes is right.

**Main conversation's cache** (`promptCacheTtl`). On a Claude subscription it is an hour already. Suggest a change only if the other column is 1% or more.

If the script itself seems wrong for them, for example because they use a model it has no price for (it then assumes Opus 5 prices), say so instead of guessing.

## 3. Tell them

In a few plain sentences: what share of their usage each change would have saved, what you suggest, and what it costs them (reports come later; an hour's cache is dearer for subagents that never wait). Then ask which ones they want.

## 4. Apply what they said yes to

- **Plugin:** they type `/plugin install quiet-agents --marketplace larstalian/quiet-agents`. The wait is its one option, `minutes`: `/plugin configure quiet-agents@quiet-agents`.
- **Cache settings:** add the key to `~/.claude/settings.json`, keeping everything else in it. Not if `FORCE_PROMPT_CACHING_5M`, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` or `CLAUDE_CODE_PROMPT_CACHE_TTL` is set: those win, so tell them. [How it works](https://code.claude.com/docs/en/prompt-caching#choose-the-ttl-yourself).

Say how to undo it: `/plugin uninstall quiet-agents@quiet-agents`, and remove the key.

## 5. Check again

After a week with the changes, run the script again. "Woken" should be far lower than before, and `subagentPromptCacheTtl` should show `1h: as now`.
