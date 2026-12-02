# Recall

**Human-in-the-loop AI session memory. Nothing gets saved without your approval.**

Recall is a self-hosted, open-source memory system for Claude Code. At the end of every session, it presents a curated list of candidates — decisions, discoveries, gotchas, corrections — and lets you approve, edit, or decline each one before anything touches the database.

No auto-saves. No hallucination-amplifying noise. Just the memories you actually want.

---

## Why Recall

Most AI memory systems auto-save everything. That creates two problems:

1. **Low signal-to-noise** — every tool call becomes a "memory", burying the things that actually matter
2. **Hallucination risk** — stale or wrong auto-saved facts get retrieved and amplified in future sessions

Recall flips the model: Claude proposes, you decide.

---

## Features

- **Wrap workflow** — end-of-session review queue with approve / edit / decline per item
- **Session onboarding** — Claude asks scoping questions at session start to anchor retrieval
- **File-aware memory** — memories link to the files they touch; open a file, surface its history
- **Domain classification** — backend / frontend / api / db / ui-ux / infra and more
- **Confidence rating** — 1–3 scale so stale memories are surfaced with appropriate weight
- **Knowledge graph** — link related memories together
- **Beautiful dashboard** — timeline grouped by domain + repo, review queue, file explorer
- **Dual DB** — SQLite locally (zero config), Postgres for cloud/team use
- **Full Claude Code integration** — MCP server + hooks + skill, drop-in replacement

---

## Quick Start

Requires [Bun](https://bun.sh). In Claude Code:

```
/plugin install recall --marketplace omaremam/claude-recall
```

That's it: tools, hooks and the wrap skill are installed, and memories live in `~/.recall/`.

For the dashboard, or to set it up without the plugin system:

```bash
git clone https://github.com/omaremam/claude-recall && cd claude-recall && bun install
bun packages/cli/src/index.ts start       # worker for the dashboard (optional)
bun packages/cli/src/index.ts integrate   # manual alternative to the plugin
```

---

## How It Works

### 1. Session Start
When you open Claude Code, Recall injects recent memories for the current repo (current branch first). The repo comes from the `origin` remote, or the folder name if there is none.

### 2. During the Session
Nothing is saved automatically. Claude works normally.

### 3. Wrap
When you're done, say **"wrap"** or run `/wrap`. If the conversation gets compacted first, a PreCompact hook makes the summary keep the wrap candidates and points the wrap at the full pre-compaction transcript. Candidates that look like an existing memory are flagged, and `u` updates that memory instead of saving a duplicate.

Recall scans the conversation for memorable items and presents a review queue:

```
Memory Review
──────────────────────────────────────────────────────
[1] ⚖️ decision  "Use EXISTS subqueries over JOINs for multi-table OR search"
    Domain: backend, database
    Files: src/repositories/customer.py
    Why saving: Non-obvious choice with measurable perf impact
    → a (approve) / e (edit) / d (decline)

[2] 🔵 discovery  "Tortoise ORM doesn't support complex multi-table OR — use raw SQL"
    Domain: backend, database
    Files: src/repositories/customer.py
    Why saving: Non-obvious gotcha, not in docs
    → a / e / d
──────────────────────────────────────────────────────
Reply: e.g. "1a 2a" or "1e title: better title | 2d"
```

Only approved items reach the database.

### 4. Dashboard
Open `http://localhost:3001` to browse your memory timeline (grouped by domain and repo), manage the review queue, and explore memories by file.

---

## Architecture

```
recall/
├── packages/
│   ├── core/          # DB layer, schema, adapters (SQLite + Postgres)
│   ├── worker/        # HTTP API server (Bun + Hono)
│   ├── mcp/           # MCP server — recall_* tools for Claude Code
│   ├── dashboard/     # Next.js 15 dashboard
│   └── cli/           # `recall` CLI
├── integrations/
│   └── claude-code/
│       ├── skills/session-wrap/   # The wrap workflow skill
│       └── hooks.json             # SessionStart injection only
└── docs/
```

**Data lives at `~/.recall/`** — never inside the repo.

---

## Database

| Field | Description |
|---|---|
| `type` | decision / discovery / bugfix / feature / change / refactor |
| `domain` | backend / frontend / api / db / ui-ux / infra / security / ... |
| `narrative` | The "why" — always required |
| `files` | File paths touched (enables file-based retrieval) |
| `repo` | Git repo name |
| `git_branch` | Branch it was created on |
| `confidence` | 1=low / 2=medium / 3=high |
| `tags` | User-defined labels |
| `linked_memories` | IDs of related memories |
| `facts` | Bullet-point key facts |

---

## MCP Tools (Claude Code)

| Tool | Description |
|---|---|
| `recall_context` | Inject recent memories at session start |
| `recall_search` | Full-text search |
| `recall_by_file` | All memories for a specific file — no keyword guessing |
| `recall_by_tag` | Filter by tags |
| `recall_linked` | Get linked memories |
| `recall_add_pending` | Stage wrap candidates |
| `recall_approve` / `recall_decline` | Process review queue |

---

## Integration Guide

See [integrations/claude-code/README.md](integrations/claude-code/README.md) for the full Claude Code setup — MCP server, session-start hook, session-wrap skill, tool reference, and the complete session lifecycle.

---


## Contributing

PRs welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## License

MIT © [Omar Emam](https://github.com/omaremam)
