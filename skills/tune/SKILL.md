---
name: tune
description: Find out from the user's own Claude Code transcripts where their tokens go, and suggest what would save them some without changing the work: the quiet-agents plugin and prompt cache lifetimes. Use when they want to use fewer tokens or hit their usage limit less, or ask whether quiet-agents is worth it.
---

# Use fewer tokens, the way this person works

People work differently. Someone who runs three subagents a day needs other settings than someone who runs a hundred. So measure first, suggest what fits, and change nothing until they have said yes.

## 1. Measure

Run `replay.py`, which is beside this file. It needs Python 3 and nothing else.

```
python3 replay.py --days 7
```

It reads the transcripts in `~/.claude/projects`, sends nothing anywhere, changes nothing, and prints counts and percentages only. Don't open the transcripts yourself: the script has what you need. If it finds too little, try `--days 30`. If last week was unusual for them, compare a few lengths.

The numbers are estimates from tokens at API prices. A subscription's limits may count differently. A model the script has no price for counts as Opus 5: say so if they use one.

Look at `~/.claude/settings.json` too, only for the keys named below, so you don't suggest what they already have. Don't print the rest of it.

**The total** is the last line, "Together": the plugin and, if it pays for them, the 1-hour cache for subagents, which the plugin's part between subagents needs. Give them that one, and say how much of it is the cache setting and how much the plugin. Don't add the main conversation's cache to it: they overlap. The setting pays when subagents wait, for a build or a review. The plugin pays when many background agents report to one conversation, or write to each other. Where they rarely do either, the total is small. Say so.

## 2. Suggest what saves without changing the work

**Subagents' prompt cache**, `"subagentPromptCacheTtl": "1h"`. Suggest it if the 1h column and the line between subagents add up to 1% or more, or the 1h column alone if they don't want the plugin. It pays when subagents pause for 5 to 60 minutes, for a build or a review. If "Together" leaves it out, theirs rarely wait and 5 minutes is right. How many subagents they run says little about it.

**Main conversation's cache**, `"promptCacheTtl"`. On a Claude subscription it is an hour already. With an API key it is 5 minutes. Suggest the other one only if its column is 1% or more.

**The quiet-agents plugin.** Suggest it if its two parts save 1% or more of all usage. Count the part between subagents only with the 1-hour cache for them. Below that, tell them it isn't worth installing. That is a fine answer.

## 3. Only if they ask how to save more

These change the results, so don't bring them up yourself. If they ask, run the script with `--more`, and say what each gives up.

**Shorter conversations**, `"autoCompactWindow": 300000`, or another size of at least 100000. Claude summarises the conversation when it gets that long, so it forgets details sooner. The share printed is what re-reading the part beyond that size took. The real saving is smaller, as each summary costs something too. `/clear` between unrelated tasks does the same and loses nothing they need.

**Subagents on a cheaper model.** The share printed assumes Sonnet needs the same tokens and does the job as well, which it may not. Suggest trying it on simple, well-described work first: `model: sonnet` in the frontmatter of the agents that do it. For every subagent at once, in `env` in the settings file: `CLAUDE_CODE_SUBAGENT_MODEL` set to `sonnet`, and `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` to `1`.

**Idle compaction**, `"idleCompaction"`. It is on by default and saves: a conversation of over 200,000 tokens left for about an hour is replaced by a summary. If they come back to old sessions and miss what Claude knew, `false` keeps the whole conversation, and their first message after a break costs more.

## 4. Tell them, and ask

Keep it to a few plain sentences: where their tokens go, what you suggest, and what share it would have saved. Say what isn't worth it for them. Then ask which they want.

## 5. Apply what they said yes to

- **Settings** go in `~/.claude/settings.json`. Keep everything else in it. For one project only, use `.claude/settings.local.json` there. Running sessions pick the cache settings up by themselves.
- **Environment variables win over settings.** If `FORCE_PROMPT_CACHING_5M`, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL`, `CLAUDE_CODE_PROMPT_CACHE_TTL` or `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is set, tell them.
- **The plugin** they install themselves: `/plugin install quiet-agents --marketplace larstalian/quiet-agents`. There is nothing to set.

Say how to undo each: remove the key, or `/plugin uninstall quiet-agents@quiet-agents`.

The settings are described in the [settings reference](https://code.claude.com/docs/en/settings-reference), and other ways to save in [Manage costs](https://code.claude.com/docs/en/costs#reduce-token-usage). Check there if something here doesn't match their version.

## 6. Check again

After a week, run the script again and compare. If something they turned on made it dearer, say so and offer to take it back.
