import { eq, and, inArray } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { SQLiteDB } from '../adapters/sqlite.ts'
import { pendingReview, memories, memoryFiles } from '../schema/sqlite.ts'
import type { Memory, NewMemory, NewPendingReview, PendingReview } from '../schema/types.ts'
import { normaliseMemory, normalisePendingReview } from '../schema/types.ts'
import { getMemory, updateMemory } from './memories.ts'

// Helper to get the raw bun:sqlite Database from a drizzle SQLiteDB
import type { Database } from 'bun:sqlite'
function getRawClient(db: SQLiteDB): Database {
  return (db as unknown as { $client: Database }).$client
}

// ─── Insert ────────────────────────────────────────────────────────────────────

export async function insertPending(
  db: SQLiteDB,
  candidates: NewPendingReview[],
): Promise<PendingReview[]> {
  if (candidates.length === 0) return []

  const rows: NewPendingReview[] = candidates.map((c) => ({
    ...c,
    id: c.id ?? nanoid(),
    created_at: c.created_at ?? new Date(),
  }))

  await db.insert(pendingReview).values(rows)

  // Fetch all inserted rows in a single query (fix #4 — no N+1)
  const ids = rows.map((r) => r.id as string)
  const inserted = await db
    .select()
    .from(pendingReview)
    .where(inArray(pendingReview.id, ids))

  // Return in original insertion order
  const byId = new Map(inserted.map((r) => [r.id, r]))
  return ids
    .map((id) => byId.get(id))
    .filter((r): r is typeof inserted[0] => r !== undefined)
    .map((r) => normalisePendingReview(r))
}

// ─── Get Pending ───────────────────────────────────────────────────────────────

export async function getPendingReview(
  db: SQLiteDB,
  params: { project?: string; repo?: string; status?: 'pending' | 'approved' | 'declined' },
): Promise<PendingReview[]> {
  const conditions = []

  if (params.project) conditions.push(eq(pendingReview.project, params.project))
  if (params.repo) conditions.push(eq(pendingReview.repo, params.repo))

  const status = params.status ?? 'pending'
  conditions.push(eq(pendingReview.status, status))

  const rows = await db
    .select()
    .from(pendingReview)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(pendingReview.created_at)

  return rows.map((r) => normalisePendingReview(r))
}

// ─── Update Status ─────────────────────────────────────────────────────────────

export async function updatePendingStatus(
  db: SQLiteDB,
  id: string,
  status: 'approved' | 'declined',
  edits?: Partial<NewPendingReview>,
): Promise<PendingReview> {
  const updateData: Partial<NewPendingReview> = {
    ...edits,
    status,
  }

  await db.update(pendingReview).set(updateData).where(eq(pendingReview.id, id))

  const rows = await db.select().from(pendingReview).where(eq(pendingReview.id, id)).limit(1)
  if (!rows[0]) throw new Error(`Pending review not found: ${id}`)
  return normalisePendingReview(rows[0])
}

// ─── Batch Process ─────────────────────────────────────────────────────────────

export async function batchProcessPending(
  db: SQLiteDB,
  approvals: Array<{ id: string; edits?: Partial<NewPendingReview> }>,
  declines: string[],
): Promise<{ saved: Memory[]; declined: number }> {
  const raw = getRawClient(db)
  const savedIds: string[] = []

  // Process each approval atomically — insert memory + mark approved in one transaction
  // (fix #6 — prevents partial state if process crashes mid-approval)
  for (const { id, edits } of approvals) {
    const rows = await db
      .select()
      .from(pendingReview)
      .where(eq(pendingReview.id, id))
      .limit(1)

    const pending = rows[0]
    if (!pending) continue

    // Apply edits on top of pending data
    const merged = { ...pending, ...edits }

    const memoryId = nanoid()
    const now = new Date()

    const newMemory: NewMemory = {
      id: memoryId,
      type: (merged.type ?? 'decision') as NewMemory['type'],
      domain: merged.domain ?? [],
      title: merged.title,
      subtitle: merged.subtitle ?? null,
      narrative: merged.narrative,
      facts: merged.facts ?? [],
      project: merged.project ?? null,
      repo: merged.repo ?? null,
      files: merged.files ?? [],
      tags: merged.tags ?? [],
      git_branch: merged.git_branch ?? null,
      confidence: ((merged as Record<string, unknown>).confidence as number | undefined) ?? 2,
      linked_memories: [],
      session_id: merged.session_id ?? null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    }

    const fileList: string[] = Array.isArray(newMemory.files) ? newMemory.files : []

    // Atomically: insert memory + insert memory_files + mark pending approved (fix #6)
    const doApproval = raw.transaction(() => {
      raw.run(
        `INSERT INTO memories
          (id, type, domain, title, subtitle, narrative, facts, project, repo, files, tags,
           git_branch, confidence, linked_memories, session_id, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newMemory.id!,
          newMemory.type,
          JSON.stringify(newMemory.domain ?? []),
          newMemory.title,
          newMemory.subtitle ?? null,
          newMemory.narrative,
          JSON.stringify(newMemory.facts ?? []),
          newMemory.project ?? null,
          newMemory.repo ?? null,
          JSON.stringify(newMemory.files ?? []),
          JSON.stringify(newMemory.tags ?? []),
          newMemory.git_branch ?? null,
          newMemory.confidence ?? 2,
          JSON.stringify(newMemory.linked_memories ?? []),
          newMemory.session_id ?? null,
          now.getTime(),
          now.getTime(),
          null,
        ],
      )

      for (const fp of fileList) {
        raw.run(
          `INSERT OR IGNORE INTO memory_files (memory_id, file_path, repo) VALUES (?, ?, ?)`,
          [memoryId, fp, newMemory.repo ?? null],
        )
      }

      raw.run(
        `UPDATE pending_review SET status = 'approved' WHERE id = ?`,
        [id],
      )
    })

    doApproval()
    savedIds.push(memoryId)
  }

  // Process declines — batch update in one query
  if (declines.length > 0) {
    // Use inArray for a single query rather than one per id
    await db
      .update(pendingReview)
      .set({ status: 'declined' })
      .where(inArray(pendingReview.id, declines))
  }

  // Fetch all saved memories in one query (fix #4)
  const saved: Memory[] = []
  if (savedIds.length > 0) {
    const memRows = await db
      .select()
      .from(memories)
      .where(inArray(memories.id, savedIds))

    // Return in the same order as approvals were processed
    const byId = new Map(memRows.map((r) => [r.id, r]))
    for (const id of savedIds) {
      const r = byId.get(id)
      if (r) saved.push(normaliseMemory(r))
    }
  }

  return { saved, declined: declines.length }
}

// ─── Approve as update of an existing memory ──────────────────────────────────

function union(a: unknown, b: unknown): string[] {
  const xs = [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])] as string[]
  return [...new Set(xs)]
}

/**
 * Approve a pending candidate by folding it into an existing memory instead of
 * creating a near-duplicate. Title/narrative/subtitle are replaced by the
 * candidate's (newer) wording; list fields are unioned.
 */
export async function approvePendingAsUpdate(
  db: SQLiteDB,
  pendingId: string,
  memoryId: string,
  edits?: Partial<NewPendingReview>,
): Promise<Memory> {
  const rows = await db.select().from(pendingReview).where(eq(pendingReview.id, pendingId)).limit(1)
  const pending = rows[0]
  if (!pending) throw new Error(`Pending review not found: ${pendingId}`)
  const existing = await getMemory(db, memoryId)
  if (!existing) throw new Error(`Memory not found: ${memoryId}`)

  const merged = normalisePendingReview({ ...pending, ...edits } as typeof pending)
  const updated = await updateMemory(db, memoryId, {
    title: merged.title,
    narrative: merged.narrative,
    subtitle: merged.subtitle ?? existing.subtitle,
    facts: union(existing.facts, merged.facts),
    domain: union(existing.domain, merged.domain),
    tags: union(existing.tags, merged.tags),
    files: union(existing.files, merged.files),
  })
  await db.update(pendingReview).set({ status: 'approved' }).where(eq(pendingReview.id, pendingId))
  return updated
}
