# Claude Code Integration

This guide covers everything needed to connect Claude Code to Recall and make the integration work flawlessly — from first-time setup through the full session lifecycle.

---

## Prerequisites

- **Bun** installed (`curl -fsSL https://bun.sh/install | bash`)
- **Claude Code** installed

The worker (`recall start`) is only needed for the dashboard. Claude's tools and hooks read the database directly.

---

## Install as a plugin (recommended)

Requires [Bun](https://bun.sh) on your `PATH`. In Claude Code:

```
/plugin install recall --marketplace omaremam/claude-recall
```

(On older Claude Code: `/plugin marketplace add omaremam/claude-recall`, then `/plugin install recall@claude-recall`.)

This installs the MCP server, the SessionStart/PreCompact hooks and the session-wrap skill in one step,
and `/plugin uninstall recall` removes them. No worker needs to be running: the tools and hooks open
`~/.recall/data/recall.db` directly. Run `recall start` only when you want the dashboard.

The plugin runs a prebuilt bundle (`dist/recall.js`). After changing code, rebuild it with
`bun run build:plugin` from the repo root.

## Startup context: index mode (default)

At session start Recall injects a one-line index of the repo's memories (about 22 tokens each,
default 50), not full memories (about 100 tokens each). Claude fetches the full text with `recall_get`
(it accepts the short 8-character IDs) when a title touches the task. Configure it in
`~/.recall/config.json` or with env vars:

| Setting | Env var | Values | Default |
|---|---|---|---|
| `startupMode` | `RECALL_STARTUP_MODE` | `index`, `full`, `off` | `index` |
| `startupLimit` | `RECALL_STARTUP_LIMIT` | number | 50 (index) / 8 (full) |

Measured with realistic titles: index 50 ≈ 1,200 tokens, index 100 ≈ 2,250, full 8 ≈ 820.

## Manual setup

Three things need to be configured in Claude Code: the MCP server, the session-start hook, and the session-wrap skill.

### 1. MCP Server

The MCP server exposes the `recall_*` tools to Claude. Add it to `~/.claude/settings.json`:

```json
{
  "mcpServers": {
    "recall": {
      "command": "recall",
      "args": ["mcp"],
      "env": {}
    }
  }
}
```

Or copy the pre-built config:

```bash
cp integrations/claude-code/mcp.json ~/.claude/mcp.json
```

### 2. Session-Start Hook

The hook fires when a new session starts and prompts Claude to ask anchoring questions and load memories. Add to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|clear|compact",
        "hooks": [
          {
            "type": "command",
            "command": "recall hook session-start",
            "timeout": 30
          }
        ]
      }
    ]
  }
}
```

Or copy the pre-built config:

```bash
cp integrations/claude-code/hooks.json ~/.claude/hooks.json
```

### 3. Session-Wrap Skill

The skill defines the wrap workflow — how Claude scans the conversation, stages candidates, presents the review queue, and processes approvals. Copy it to Claude Code's skills directory:

```bash
mkdir -p ~/.claude/skills/session-wrap
cp integrations/claude-code/skills/session-wrap/SKILL.md ~/.claude/skills/session-wrap/SKILL.md
```

Claude Code loads skills from `~/.claude/skills/`. Once placed, the `/wrap` command and natural-language triggers (`wrap`, `done`, `finish`) automatically invoke this skill.

---

## Session Lifecycle

### Session Start

When a session opens, the `SessionStart` hook fires and outputs the following prompt to Claude:

```
Before we begin, a few quick questions to anchor memory retrieval:
1. Repo: <auto-detected>  — correct? (y/n or type correction)
2. Branch: <auto-detected>  — correct? (y/n or type correction)
3. Goal for this session? (1 sentence)
4. Domain focus? (backend / frontend / api / db / ui-ux / infra / other / skip)
```

**Claude must:**
1. Ask these questions verbatim as the very first response
2. Wait for the user's answers
3. Call `recall_context` with the confirmed `repo` and `branch` to load recent memories
4. Briefly summarise what was loaded (or note if nothing exists yet)
5. Proceed with the session

The answers to questions 3 and 4 are used to guide `recall_search` calls during the session — not passed to `recall_context` directly. `recall_context` is scoped by repo + branch only.

### During the Session

Claude works normally. Two tools are available on-demand:

**`recall_by_file`** — call this when opening or modifying a file the user hasn't seen before in the session. Surfaces past decisions, gotchas, and context tied to that specific file. Do not call this for every file — only when the file is new to the current session or the user is debugging something unexpected.

**`recall_search`** — call this when the user mentions a concept, pattern, or problem that sounds like something that may have been solved or decided before. Use the goal and domain from the session-start answers to make the query more targeted.

Nothing is saved during the session. Claude's job is to retrieve and use memories, not create them.

### Session End — Wrap

When the user says `wrap`, `done`, `finish`, `end session`, or `/wrap`, the session-wrap skill activates. The skill governs the entire closing workflow — Claude follows it exactly.

**Summary of what the skill does:**

1. **Scan** the full conversation for items worth saving — decisions with rationale, non-obvious discoveries, bugfix root causes, corrections the user made to Claude's approach. Skip task completions, ephemeral state, and anything already in the codebase.

2. **Stage** each candidate by calling `recall_add_pending`. Required fields: `type`, `title`, `narrative` (the *why*), `domain`, `repo`, `git_branch`. Optional: `facts`, `files`, `tags`.

3. **Present** the review queue in a structured format with `[n]`, type emoji, title, domain, files, and narrative for each item. Ask for approval before writing anything.

4. **Process** the user's response: `na` = approve item n, `nd` = decline, `ne title: X | narrative: Y` = approve with edits. Call `recall_approve` or `recall_decline` for each.

5. **Report** the final count: saved N, declined N.

**Nothing is written until the user explicitly approves.** `recall_add_pending` only stages — `recall_approve` is what creates the memory.

---

## MCP Tools Reference

All tools are prefixed `recall_` and available inside any Claude Code session once the MCP server is configured.

| Tool | When to call | Key params |
|---|---|---|
| `recall_context` | Session start, after anchoring questions | `repo`, `branch`, `limit` |
| `recall_search` | User mentions a known topic, concept, or pattern | `query`, `repo`, `domain`, `type` |
| `recall_by_file` | Opening or debugging a file new to the session | `path`, `repo` |
| `recall_by_tag` | User references a specific tag | `tags` |
| `recall_recent` | Quick "what did we work on last" lookup | `repo`, `limit` |
| `recall_get` | Fetch specific memories by ID | `ids` |
| `recall_linked` | Follow links from a retrieved memory | `id` |
| `recall_add_pending` | Stage candidates during wrap | `candidates[]` |
| `recall_approve` | Approve a staged candidate (with optional edits) | `id`, `edits?` |
| `recall_decline` | Decline a staged candidate | `id` |

### Memory fields

Every memory has:

| Field | Values | Notes |
|---|---|---|
| `type` | `decision` `discovery` `bugfix` `feature` `change` `refactor` | Required |
| `domain` | `backend` `frontend` `api` `database` `infrastructure` `ui-ux` `mobile` `architecture` `security` `performance` `testing` `documentation` `product` `business` | Array, first element is primary |
| `title` | string | Specific and searchable — not "fixed bug" |
| `narrative` | string | The *why* in 1–2 sentences — required, no exceptions |
| `facts` | string[] | Supporting bullet points |
| `files` | string[] | File paths touched — enables `recall_by_file` |
| `repo` | string | Git repo name |
| `git_branch` | string | Branch name |
| `confidence` | `1` `2` `3` | 1=low, 2=medium, 3=high |
| `tags` | string[] | Free-form labels |

### Staleness

Memories surface a warning at retrieval time:
- **> 60 days** — `(~may be stale)` appended
- **> 180 days** — `⚠️ LIKELY STALE` appended

Claude should mention staleness to the user when retrieving old memories so they can decide whether to trust them.

---

## Domain Classification

Domains are an enum — do not invent new values. Use the closest match:

| Domain | Use for |
|---|---|
| `backend` | Server-side logic, services, workers, queues |
| `frontend` | Browser UI, components, state management |
| `api` | API design, endpoints, contracts, serialisation |
| `database` | Schema, migrations, queries, indexes |
| `infrastructure` | Docker, CI/CD, deployment, cloud config |
| `ui-ux` | Design decisions, UX patterns, accessibility |
| `mobile` | iOS, Android, React Native |
| `architecture` | System design, cross-cutting structural decisions |
| `security` | Auth, permissions, encryption, vulnerabilities |
| `performance` | Optimisation, caching, profiling |
| `testing` | Test strategy, fixtures, coverage decisions |
| `documentation` | Docs structure, writing decisions |
| `product` | Feature decisions, product direction |
| `business` | Business rules, compliance, legal constraints |

A memory can have multiple domains — put the primary one first.

---

## What Makes a Good Memory

**Save:**
- Why a non-obvious approach was chosen over the obvious one
- A gotcha that isn't in the docs and caused real confusion
- A correction the user made to Claude's default behaviour
- The root cause of a bug that could recur

**Skip:**
- What files were changed (that's git history)
- That a feature was completed
- Anything directly readable from the codebase
- One-off context ("use the staging DB today")

**Title test:** Would a future version of Claude, with no session context, find this memory by searching for the title? If not, the title is too vague.

**Narrative test:** Can you write a clear one-sentence *why*? If not, the item probably shouldn't be saved.

---

## Dashboard

The Recall dashboard runs at `http://localhost:3001` and shows:

- **Timeline** — all memories grouped by domain and repo, with edit / delete / confidence controls
- **Review Queue** — pending candidates awaiting your approval
- **File Explorer** — browse the repo file tree and see memories per file

Open the dashboard after each wrap to review what was saved and adjust confidence or edit any memory that needs clarification.

---

## Troubleshooting

**Claude isn't asking the startup questions**
The `SessionStart` hook isn't firing. Verify `hooks.json` is correctly merged into `~/.claude/settings.json` and restart Claude Code.

**`recall_context` returns an error**
The worker isn't running. Run `recall start` or `bun run --filter @recall/worker dev` and try again.

**Wrap isn't triggering the skill**
The skill file isn't in place. Verify `~/.claude/skills/session-wrap/SKILL.md` exists.

**Memory saved but not showing in dashboard**
Hard-refresh the dashboard (`Ctrl+Shift+R`). If still missing, check the worker logs — the `recall_approve` call may have failed silently.

**Memories from another project are appearing**
The `repo` filter wasn't passed to `recall_context`. Make sure Claude uses the confirmed repo name from the anchoring questions, not a default.
