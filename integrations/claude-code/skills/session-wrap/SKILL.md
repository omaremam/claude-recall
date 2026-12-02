---
name: session-wrap
description: Use when user says wrap, done, finish, end session, or /wrap. Presents human-in-the-loop memory review — nothing is written without explicit approval per item.
---

## Session Wrap Workflow

You are closing the session. Your job is to extract durable knowledge from this conversation and let the user decide what gets saved.

---

### Step 1: Scan the conversation

Before proposing anything, scan the full conversation. If the context says the conversation
was compacted and gives a pre-compaction transcript path, read that file too (JSONL; look at
the user and assistant messages) and check the summary's "Recall wrap candidates" section. Only surface items that meet ALL of these criteria:

- **Non-obvious** — not derivable by reading the codebase
- **Cross-session relevant** — useful in a future session, not just today
- **Has a clear "why"** — a decision rationale, a non-obvious gotcha, a correction the user gave you

**Always skip:**
- Ephemeral state (what files were open, what tasks were done)
- File paths and function names in isolation
- Task completion status ("we finished X")
- One-off context that won't recur
- Things already documented in the codebase

**Types to look for:**

| Type | Save when... |
|---|---|
| ⚖️ decision | Architectural or design choice with a rationale |
| 🔵 discovery | Non-obvious system or tool behavior |
| 🔴 bugfix | Non-obvious root cause that could recur |
| 🟣 feature | Architecture decision made during implementation |
| ✅ change | User corrected your approach or behavior |
| 🔄 refactor | Structural pattern chosen for a reason |

If you find zero qualifying items, say: "Nothing worth saving from this session." and stop.

---

### Step 2: Stage candidates

Call `recall_add_pending` for each candidate. Each call must include:

- `type` — one of: decision, discovery, bugfix, feature, change, refactor
- `title` — specific and searchable (bad: "fixed bug"; good: "Tortoise ORM multi-table OR requires raw SQL")
- `narrative` — the WHY in 1-2 sentences. If you cannot write a clear narrative, skip the item.
- `domain` — array from: backend, frontend, mobile, infrastructure, database, api, product, business, ui-ux, security, performance, testing, documentation, architecture
- `files` — file paths touched that are relevant to this memory
- `repo` / `git_branch` — optional; if omitted, Recall detects them from the working directory (remote name, else the repo folder name)
- `facts` — optional bullet points for supporting detail
- `tags` — optional user-defined labels

---

### Step 3: Present the review queue

`recall_add_pending` reports possible duplicates (`↳ possible duplicate of memory <id>`).
For those items, show a `Similar:` line and add the `u` option (update the existing memory
instead of saving a new one).

After staging all candidates, present the queue in this exact format:

```
Memory Review — {n} candidates
──────────────────────────────────────────────────────────
[1] ⚖️ decision  "Title here"
    Domain: backend, database
    Files: src/repositories/customer.py
    Narrative: The why in one sentence.
    → a (approve) · e (edit) · d (decline)

[2] 🔵 discovery  "Title here"
    Domain: backend
    Files: src/models/order.py
    Narrative: The why in one sentence.
    Similar: #k3J9x "Existing memory title" (80% overlap)
    → a · e · d · u (update #k3J9x instead)
──────────────────────────────────────────────────────────
Reply format: "1a 2d 2u 3e title: new title | narrative: updated"
Or: "all" to approve everything
```

**Do not call `recall_approve` or `recall_decline` until the user responds.**

---

### Step 4: Process the user's response

Parse each token in the reply:

- `all` → call `recall_approve(id)` for every staged candidate
- `{n}a` → call `recall_approve(id)` for item n
- `{n}d` → call `recall_decline(id)` for item n
- `{n}u` → call `recall_approve(id, update_id: <similar memory id>)` to fold it into the existing memory
- `{n}e title: X | narrative: Y` → call `recall_approve(id, { title: X, narrative: Y })` with the user's edits applied

Process all items in a single pass. For any item not mentioned, do not approve or decline — ask the user.

---

### Step 5: Report

After processing:

```
Saved {n} memories: #id1 (title), #id2 (title)
Declined {n}
```

---

### Rules — enforce these strictly

- **Zero writes before user response.** Stage candidates, present the queue, then wait. Never call `recall_approve` before the user replies.
- **No memory without a "why".** If you cannot write a clear narrative explaining the reason behind a decision or discovery, skip the item entirely.
- **One fact per memory.** Do not bundle multiple decisions into one entry. If two things happened for different reasons, they are two memories.
- **Specific titles.** At session start Claude often sees only the title (index mode), so the title alone must say what the memory is about and when it applies. Titles must be searchable. A vague title like "fixed routing issue" will fail future retrieval. Prefer "React Router v6 requires element prop, not component."
- **Never write to MEMORY.md.** The `recall_add_pending` and `recall_approve` MCP tools are the only write targets.
