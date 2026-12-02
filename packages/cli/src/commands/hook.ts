import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  loadConfig,
  getDatabase,
  initDatabase,
  searchMemories,
  detectScope,
  type Memory,
} from '@recall/core'

// Claude Code passes hook input as JSON on stdin.
interface HookInput {
  session_id?: string
  transcript_path?: string
  cwd?: string
  source?: 'startup' | 'resume' | 'clear' | 'compact' | 'fork'
  trigger?: 'manual' | 'auto'
}

async function readInput(): Promise<HookInput> {
  if (process.stdin.isTTY) return {}
  try {
    const raw = await Bun.stdin.text()
    return raw.trim() ? (JSON.parse(raw) as HookInput) : {}
  } catch {
    return {}
  }
}

function sessionStatePath(sessionId: string): string {
  const dir = join(loadConfig().dataDir, 'sessions')
  mkdirSync(dir, { recursive: true })
  return join(dir, `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
}

/** Current branch first, then the rest of the repo, newest first. */
async function loadMemories(repo: string, branch: string, limit = 8): Promise<Memory[]> {
  const config = loadConfig()
  const adapter = await getDatabase(config)
  try {
    await initDatabase(adapter, config)
    const db = adapter.db
    const onBranch = branch ? (await searchMemories(db, { repo, branch, limit })).items : []
    const rest = (await searchMemories(db, { repo, limit })).items
      .filter((m) => !onBranch.some((o) => o.id === m.id))
    return [...onBranch, ...rest].slice(0, limit)
  } finally {
    adapter.close()
  }
}

const TYPE_SHORT: Record<string, string> = {
  decision: 'decision', discovery: 'discovery', bugfix: 'bugfix',
  feature: 'feature', change: 'correction', refactor: 'refactor',
}

/** Lean startup context: one line per memory, ~15 tokens each. */
export function formatIndex(memories: Memory[], repo: string): string {
  if (!memories.length) return ''
  const lines = [`## Recall index — ${memories.length} ${memories.length === 1 ? 'memory' : 'memories'} for ${repo} (titles only)`]
  for (const m of memories) {
    const days = Math.floor((Date.now() - new Date(m.created_at).getTime()) / 86_400_000)
    const stale = days > 180 ? ', likely stale' : days > 60 ? ', maybe stale' : ''
    lines.push(`- ${m.id.slice(0, 8)} ${TYPE_SHORT[m.type] ?? m.type}: ${m.title} (${days}d${stale})`)
  }
  lines.push('', 'Before working on anything a title above touches, call recall_get with its id(s) to read the full memory. Do not guess the details from the title.')
  return lines.join('\n')
}

function formatMemories(memories: Memory[], branch: string): string {
  if (!memories.length) return ''
  const lines: string[] = ['## Recent Memories\n']
  for (const m of memories) {
    const date = new Date(m.created_at).toLocaleDateString()
    const where = m.git_branch && m.git_branch !== branch ? ` (branch ${m.git_branch})` : ''
    lines.push(`**[${m.type}] ${m.title}** — ${date}${where} · id ${m.id}`)
    lines.push(m.narrative, '')
  }
  return lines.join('\n')
}

function emit(event: string, additionalContext: string): void {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } }) + '\n')
}

async function sessionStart(input: HookInput): Promise<void> {
  const { repo, branch } = detectScope(input.cwd ?? process.cwd())
  const config = loadConfig()
  const mode = config.startupMode ?? 'index'

  let memoriesText = ''
  try {
    if (mode === 'index') {
      memoriesText = formatIndex(await loadMemories(repo, branch, config.startupLimit ?? 50), repo)
    } else if (mode === 'full') {
      memoriesText = formatMemories(await loadMemories(repo, branch, config.startupLimit ?? 8), branch)
    }
  } catch {
    // DB unavailable — never block the session.
  }

  let compactNote = ''
  if (input.source === 'compact' && input.session_id) {
    const statePath = sessionStatePath(input.session_id)
    if (existsSync(statePath)) {
      try {
        const state = JSON.parse(readFileSync(statePath, 'utf-8')) as { transcript_path?: string }
        if (state.transcript_path) {
          compactNote = `
[recall] The conversation was just compacted. When the user says "wrap", also scan the
full pre-compaction transcript at ${state.transcript_path} (JSONL; read the user/assistant
messages) so decisions made before compaction are not lost.
`
        }
      } catch { /* ignore */ }
    }
  }

  const guidance = `
[recall] Memory is scoped to repo "${repo}"${branch ? `, branch "${branch}"` : ''}.
${mode === 'off' ? 'No memories are preloaded; use' : 'Memories for this repo are listed above (if any). Also use'} recall_search / recall_by_file
when a topic or file looks like it may have history. Do not ask the user anchoring questions.
When the user says "wrap", follow the session-wrap skill.
`

  emit('SessionStart', (memoriesText ? memoriesText + '\n' : '') + guidance + compactNote)
}

/**
 * PreCompact: stdout (exit 0) is appended to the compaction instructions. We use it to
 * keep wrap candidates alive through compaction, and remember the full transcript path
 * so the post-compact SessionStart can point the wrap at it. Never blocks compaction.
 */
async function preCompact(input: HookInput): Promise<void> {
  if (input.session_id && input.transcript_path) {
    writeFileSync(
      sessionStatePath(input.session_id),
      JSON.stringify({ transcript_path: input.transcript_path, compacted_at: new Date().toISOString() }),
    )
  }
  process.stdout.write(`Recall memory: this session may not have been wrapped yet. In the summary, keep a
section "Recall wrap candidates" listing, one line each with its reason: decisions with their
rationale, non-obvious discoveries or gotchas, root causes of bugs fixed, and corrections the
user made to your approach. Include the file paths involved.${input.transcript_path ? `
Also state that the full pre-compaction transcript is at ${input.transcript_path}.` : ''}
`)
}

export async function hookCmd(args: string[]): Promise<void> {
  const input = await readInput()
  switch (args[0]) {
    case 'session-start':
      return sessionStart(input)
    case 'pre-compact':
      return preCompact(input)
    default:
      // Unknown hook: output nothing that could alter the session.
      return
  }
}
