---
name: tune
description: Find out from the user's own Claude Code transcripts where their tokens go, and suggest which settings would save them some, including the quiet-agents plugin, prompt cache lifetimes, long conversations and the model subagents run on. Use when they want to use fewer tokens or hit their usage limit less, or ask whether quiet-agents is worth it.
---

# Use fewer tokens, the way this person works

People work differently. Someone who runs three subagents a day needs other settings than someone who runs a hundred. So measure first, suggest what fits, and change nothing until they have said yes.

## 1. Measure

Run `replay.py`, which is beside this file. It needs Python 3 and nothing else.

```
python3 replay.py --days 7
```

It reads the transcripts in `~/.claude/projects`, sends nothing anywhere, changes nothing, and prints counts and percentages only. Don't open the transcripts yourself: the script has what you need. If it finds too little, try `--days 30`. If last week was unusual for them, compare a few lengths.

The numbers are estimates from tokens at API prices. A subscription's limits may count differently. The savings overlap, so don't add them up. A model the script has no price for counts as Opus 5: say so if they use one.

Look at `~/.claude/settings.json` too, only for the keys named below, so you don't suggest what they already have. Don't print the rest of it.

## 2. What saves without changing the work

**Subagents' prompt cache**, `"subagentPromptCacheTtl": "1h"`. Suggest it if the 1h column is 1% or more. It pays when subagents pause for 5 to 60 minutes, for a build or a review. Below zero, theirs rarely wait and 5 minutes is right. How many subagents they run says little about it.

**Main conversation's cache**, `"promptCacheTtl"`. On a Claude subscription it is an hour already. With an API key it is 5 minutes. Suggest the other one only if its column is 1% or more.

**The quiet-agents plugin.** Suggest it if it saves 1% or more of all usage. Below that, tell them it isn't worth installing. That is a fine answer.

## 3. What saves, but costs them something

Bring these up only if the number is large, 10% or more, and say what they give up. Never recommend one as if it were free.

**Shorter conversations**, `"autoCompactWindow": 300000`, or another size of at least 100000. Claude summarises the conversation when it gets that long, so it forgets details sooner. The share printed is what re-reading the part beyond that size took. The real saving is smaller, as each summary costs something too. `/clear` between unrelated tasks does the same and loses nothing they need.

**Subagents on a cheaper model.** The share printed assumes Sonnet needs the same tokens and does the job as well, which it may not. Suggest trying it on simple, well-described work first: `model: sonnet` in the frontmatter of the agents that do it. For every subagent at once, in `env` in the settings file: `CLAUDE_CODE_SUBAGENT_MODEL` set to `sonnet`, and `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` to `1`.

**Idle compaction**, `"idleCompaction"`. It is on by default and saves: a conversation of over 200,000 tokens left for about an hour is replaced by a summary. If they come back to old sessions and miss what Claude knew, `false` keeps the whole conversation, and their first message after a break costs more.

## 4. Tell them, and ask

In a few plain sentences: where their tokens go, what you suggest and what share it would have saved, and what each costs them. Name what isn't worth it for them. Then ask which they want.

## 5. Apply what they said yes to

- **Settings** go in `~/.claude/settings.json`. Keep everything else in it. For one project only, use `.claude/settings.local.json` there. Running sessions pick the cache settings up by themselves.
- **Environment variables win over settings.** If `FORCE_PROMPT_CACHING_5M`, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL`, `CLAUDE_CODE_PROMPT_CACHE_TTL` or `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is set, tell them.
- **The plugin** they install themselves: `/plugin install quiet-agents --marketplace larstalian/quiet-agents`. There is nothing to set.

Say how to undo each: remove the key, or `/plugin uninstall quiet-agents@quiet-agents`.

The settings are described in the [settings reference](https://code.claude.com/docs/en/settings-reference), and other ways to save in [Manage costs](https://code.claude.com/docs/en/costs#reduce-token-usage). Check there if something here doesn't match their version.

## 6. Check again

After a week, run the script again and compare. If something they turned on made it dearer, say so and offer to take it back.
