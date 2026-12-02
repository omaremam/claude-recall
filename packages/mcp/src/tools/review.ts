import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import {
  insertPending,
  batchProcessPending,
  updatePendingStatus,
  approvePendingAsUpdate,
  findSimilarMemories,
  detectScope,
  type NewPendingReview,
} from '@recall/core'
import { MEMORY_TYPE_VALUES } from '../types.js'
import { getSqliteDb, guarded, text } from '../store.js'

const CandidateSchema = z.object({
  type: z.enum(MEMORY_TYPE_VALUES),
  title: z.string(),
  narrative: z.string(),
  domain: z.array(z.string()).optional(),
  subtitle: z.string().optional(),
  facts: z.array(z.string()).optional(),
  project: z.string().optional(),
  repo: z.string().optional(),
  files: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  git_branch: z.string().optional(),
})

const EditsSchema = z.object({
  title: z.string().optional(),
  narrative: z.string().optional(),
  subtitle: z.string().optional(),
  facts: z.array(z.string()).optional(),
  domain: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  confidence: z.number().int().min(0).max(3).optional(),
}).optional()

export function registerReviewTools(server: McpServer): void {
  server.tool(
    'recall_add_pending',
    'Stage memory candidates for human review at wrap time. Returns staged IDs and, for each candidate, any existing memory that looks like the same fact (so you can offer "update existing" instead of a duplicate).',
    {
      candidates: z.array(CandidateSchema).min(1).describe('Array of memory candidates to stage for review'),
    },
    ({ candidates }) => guarded(async () => {
      const db = await getSqliteDb()
      const scope = detectScope()
      const rows = candidates.map((c) => ({
        ...c,
        repo: c.repo || scope.repo,
        git_branch: c.git_branch || scope.branch || undefined,
      })) as NewPendingReview[]
      const items = await insertPending(db, rows)

      const lines: string[] = [`Staged ${items.length} candidate${items.length !== 1 ? 's' : ''} for review.`]
      for (const [i, item] of items.entries()) {
        lines.push(`[${i + 1}] ${item.id} — ${item.title}`)
        const similar = await findSimilarMemories(db, { title: item.title, repo: item.repo })
        for (const s of similar) {
          lines.push(`    ↳ possible duplicate of memory ${s.memory.id} (${Math.round(s.score * 100)}% title overlap): "${s.memory.title}"`)
        }
      }
      return text(lines.join('\n'))
    }),
  )

  server.tool(
    'recall_approve',
    'Approve a pending memory candidate. Pass update_id to fold it into an existing memory (when the user picks "u" for a possible duplicate) instead of creating a new one.',
    {
      id: z.string().describe('Pending review item ID to approve'),
      edits: EditsSchema.describe('Optional edits to apply before saving'),
      update_id: z.string().optional().describe('Existing memory ID to update instead of creating a new memory'),
    },
    ({ id, edits, update_id }) => guarded(async () => {
      const db = await getSqliteDb()
      if (update_id) {
        const m = await approvePendingAsUpdate(db, id, update_id, edits as Partial<NewPendingReview>)
        return text(`♻️ Memory updated: #${m.id} — ${m.title}`)
      }
      const result = await batchProcessPending(db, [{ id, edits: edits as Partial<NewPendingReview> }], [])
      const saved = result.saved[0]
      if (!saved) return text(`Error: pending item ${id} not found`)
      return text(`✅ Memory saved: #${saved.id} — ${saved.title}`)
    }),
  )

  server.tool(
    'recall_decline',
    'Decline a pending memory candidate. Use during wrap review when user declines an item.',
    { id: z.string().describe('Pending review item ID to decline') },
    ({ id }) => guarded(async () => {
      await updatePendingStatus(await getSqliteDb(), id, 'declined')
      return text(`❌ Declined: #${id}`)
    }),
  )
}
