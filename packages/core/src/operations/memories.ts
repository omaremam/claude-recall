import { eq, and, or, isNull, inArray, desc, ilike, sql } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import type { Database } from 'bun:sqlite'
import type { SQLiteDB } from '../adapters/sqlite.ts'
import type { PostgresDB } from '../adapters/postgres.ts'
import { memories as sqliteMemories, memoryFiles as sqliteMemoryFiles } from '../schema/sqlite.ts'
import { memories as pgMemories, memoryFiles as pgMemoryFiles } from '../schema/postgres.ts'
import type { Memory, NewMemory, MemoryType } from '../schema/types.ts'
import { normaliseMemory } from '../schema/types.ts'

export type AnyDB = SQLiteDB | PostgresDB

export interface SearchParams {
  q?: string
  type?: MemoryType
  domain?: string
  repo?: string
  project?: string
  tag?: string
  branch?: string
  confidence?: number
  file?: string
  limit?: number
  offset?: number
}

// Drizzle bun-sqlite exposes the raw Database via $client
function getRawClient(db: SQLiteDB): Database {
  return (db as unknown as { $client: Database }).$client
}

function isPostgresDB(db: AnyDB): boolean {
  // Postgres drizzle uses postgres-js; check for absence of $client (bun:sqlite specific)
  return !('$client' in (db as object))
}

// ─── Insert ────────────────────────────────────────────────────────────────────

export async function insertMemory(db: AnyDB, data: NewMemory): Promise<Memory> {
  const id = data.id ?? nanoid()
  const now = new Date()

  const row: NewMemory = {
    ...data,
    id,
    created_at: data.created_at ?? now,
    updated_at: data.updated_at ?? now,
  }

  if (isPostgresDB(db)) {
    const pgDb = db as PostgresDB
    await pgDb.insert(pgMemories).values(row as Parameters<typeof pgDb.insert>[0] extends infer T ? never : never extends never ? typeof row : never)

    const fileList: string[] = Array.isArray(row.files) ? row.files : []
    if (fileList.length > 0) {
      await pgDb.insert(pgMemoryFiles).values(
        fileList.map((fp) => ({
          memory_id: id,
          file_path: fp,
          repo: row.repo ?? null,
        })),
      )
    }
  } else {
    const sqliteDb = db as SQLiteDB
    await sqliteDb.insert(sqliteMemories).values(row)

    const fileList: string[] = Array.isArray(row.files) ? row.files : []
    if (fileList.length > 0) {
      await sqliteDb.insert(sqliteMemoryFiles).values(
        fileList.map((fp) => ({
          memory_id: id,
          file_path: fp,
          repo: row.repo ?? null,
        })),
      )
    }
  }

  const inserted = await getMemory(db, id)
  if (!inserted) throw new Error(`Failed to retrieve inserted memory: ${id}`)
  return inserted
}

// ─── Get ───────────────────────────────────────────────────────────────────────

export async function getMemory(db: AnyDB, id: string): Promise<Memory | null> {
  if (isPostgresDB(db)) {
    const rows = await (db as PostgresDB)
      .select()
      .from(pgMemories)
      .where(eq(pgMemories.id, id))
      .limit(1)
    return rows[0] ? normaliseMemory(rows[0] as Parameters<typeof normaliseMemory>[0]) : null
  }
  const rows = await (db as SQLiteDB)
    .select()
    .from(sqliteMemories)
    .where(eq(sqliteMemories.id, id))
    .limit(1)
  return rows[0] ? normaliseMemory(rows[0]) : null
}

const UPDATABLE_COLUMNS = new Set([
  'type', 'domain', 'title', 'subtitle', 'narrative', 'facts', 'project', 'repo',
  'tags', 'git_branch', 'confidence', 'linked_memories', 'session_id',
])

/** Accepts a full id or a unique prefix (the startup index shows 8-char ids). */
export async function getMemoryByIdOrPrefix(db: AnyDB, idOrPrefix: string): Promise<Memory | null> {
  const exact = await getMemory(db, idOrPrefix)
  if (exact || idOrPrefix.length < 4) return exact
  const pattern = idOrPrefix.replace(/[\\%_]/g, (c) => '\\' + c) + '%'
  if (isPostgresDB(db)) {
    const rows = await (db as PostgresDB).select().from(pgMemories)
      .where(sql`${pgMemories.id} LIKE ${pattern} ESCAPE '\\'`).limit(2)
    return rows.length === 1 ? normaliseMemory(rows[0] as Parameters<typeof normaliseMemory>[0]) : null
  }
  const rows = getRawClient(db as SQLiteDB)
    .query<Record<string, unknown>, [string]>(`SELECT * FROM memories WHERE id LIKE ? ESCAPE '\\' LIMIT 2`)
    .all(pattern)
  return rows.length === 1 ? normaliseMemory(rows[0] as Parameters<typeof normaliseMemory>[0]) : null
}

// ─── Update ────────────────────────────────────────────────────────────────────

export async function updateMemory(
  db: AnyDB,
  id: string,
  data: Partial<NewMemory>,
): Promise<Memory> {
  const now = new Date()

  if (isPostgresDB(db)) {
    const pgDb = db as PostgresDB
    await pgDb
      .update(pgMemories)
      .set({ ...data, updated_at: now })
      .where(eq(pgMemories.id, id))

    if (data.files !== undefined) {
      await pgDb.delete(pgMemoryFiles).where(eq(pgMemoryFiles.memory_id, id))
      const fileList: string[] = Array.isArray(data.files) ? data.files : []
      if (fileList.length > 0) {
        const repoRows = await pgDb
          .select({ repo: pgMemories.repo })
          .from(pgMemories)
          .where(eq(pgMemories.id, id))
          .limit(1)
        const repo = repoRows[0]?.repo ?? null
        await pgDb.insert(pgMemoryFiles).values(
          fileList.map((fp) => ({ memory_id: id, file_path: fp, repo })),
        )
      }
    }
  } else {
    const sqliteDb = db as SQLiteDB
    // Wrap DELETE + re-INSERT of memory_files in a transaction (fix #5)
    if (data.files !== undefined) {
      const raw = getRawClient(sqliteDb)
      const doUpdate = raw.transaction(() => {
        // synchronous update via raw client inside the transaction
        raw.run(
          `UPDATE memories SET updated_at = ? WHERE id = ?`,
          [now.getTime(), id],
        )
        // Apply scalar fields (excluding files/updated_at handled separately)
        const scalarFields = { ...data }
        delete (scalarFields as Partial<NewMemory> & { files?: unknown }).files
        for (const [col, val] of Object.entries(scalarFields)) {
          // Column names cannot be bound as parameters, so only known columns
          // are allowed through. Anything else is ignored (was SQL injection).
          if (val === undefined || !UPDATABLE_COLUMNS.has(col)) continue
          const bound = val instanceof Date
            ? val.getTime()
            : Array.isArray(val)
              ? JSON.stringify(val)
              : (val as string | number | null)
          raw.run(`UPDATE memories SET ${col} = ? WHERE id = ?`, [bound, id])
        }
        const fileList: string[] = Array.isArray(data.files) ? data.files : []
        raw.run(`UPDATE memories SET files = ? WHERE id = ?`, [JSON.stringify(fileList), id])
        raw.run(`DELETE FROM memory_files WHERE memory_id = ?`, [id])
        if (fileList.length > 0) {
          const repoRow = raw.query<{ repo: string | null }, [string]>(
            `SELECT repo FROM memories WHERE id = ?`,
          ).get(id)
          const repo = repoRow?.repo ?? null
          for (const fp of fileList) {
            raw.run(
              `INSERT OR IGNORE INTO memory_files (memory_id, file_path, repo) VALUES (?, ?, ?)`,
              [id, fp, repo],
            )
          }
        }
      })
      doUpdate()
    } else {
      await sqliteDb
        .update(sqliteMemories)
        .set({ ...data, updated_at: now })
        .where(eq(sqliteMemories.id, id))
    }
  }

  const updated = await getMemory(db, id)
  if (!updated) throw new Error(`Memory not found after update: ${id}`)
  return updated
}

// ─── Soft Delete ───────────────────────────────────────────────────────────────

export async function softDeleteMemory(db: AnyDB, id: string): Promise<void> {
  if (isPostgresDB(db)) {
    await (db as PostgresDB)
      .update(pgMemories)
      .set({ deleted_at: new Date() })
      .where(eq(pgMemories.id, id))
  } else {
    await (db as SQLiteDB)
      .update(sqliteMemories)
      .set({ deleted_at: new Date() })
      .where(eq(sqliteMemories.id, id))
  }
}

// ─── Search ────────────────────────────────────────────────────────────────────

export async function searchMemories(
  db: AnyDB,
  params: SearchParams,
): Promise<{ items: Memory[]; total: number }> {
  const limit = params.limit ?? 20
  const offset = params.offset ?? 0

  if (isPostgresDB(db)) {
    return searchMemoriesPostgres(db as PostgresDB, params, limit, offset)
  }

  return searchMemoriesSQLite(db as SQLiteDB, params, limit, offset)
}

async function searchMemoriesSQLite(
  db: SQLiteDB,
  params: SearchParams,
  limit: number,
  offset: number,
): Promise<{ items: Memory[]; total: number }> {
  const client = getRawClient(db)

  const posBindings: (string | number)[] = []
  const posConditions: string[] = ['m.deleted_at IS NULL']
  let fromClause = 'FROM memories m'

  if (params.file) {
    fromClause += ` INNER JOIN memory_files mf ON mf.memory_id = m.id AND mf.file_path = ?`
    posBindings.push(params.file)
  }

  if (params.type) {
    posConditions.push(`m.type = ?`)
    posBindings.push(params.type)
  }
  if (params.repo) {
    posConditions.push(`m.repo = ?`)
    posBindings.push(params.repo)
  }
  if (params.project) {
    posConditions.push(`m.project = ?`)
    posBindings.push(params.project)
  }
  if (params.branch) {
    posConditions.push(`m.git_branch = ?`)
    posBindings.push(params.branch)
  }
  if (params.confidence !== undefined) {
    posConditions.push(`m.confidence = ?`)
    posBindings.push(params.confidence)
  }
  if (params.domain) {
    posConditions.push(`m.domain LIKE ?`)
    posBindings.push(`%"${params.domain}"%`)
  }
  if (params.tag) {
    posConditions.push(`m.tags LIKE ?`)
    posBindings.push(`%"${params.tag}"%`)
  }

  const whereClause = `WHERE ${posConditions.join(' AND ')}`

  if (params.q) {
    // FTS5 search via bun:sqlite raw queries — wrapped in try/catch for malformed queries
    try {
      const ftsFrom = fromClause + ` INNER JOIN memories_fts fts ON fts.rowid = m.rowid`
      const ftsWhere = `${whereClause} AND memories_fts MATCH ?`

      const selectSQL = `SELECT m.* ${ftsFrom} ${ftsWhere} ORDER BY rank LIMIT ? OFFSET ?`
      const countSQL = `SELECT COUNT(*) as count ${ftsFrom} ${ftsWhere}`

      const selectBindings: (string | number)[] = [...posBindings, params.q, limit, offset]
      const countBindings: (string | number)[] = [...posBindings, params.q]

      const rows = client
        .query<Record<string, unknown>, (string | number)[]>(selectSQL)
        .all(...selectBindings) as unknown as Memory[]
      const countRow = client
        .query<{ count: number }, (string | number)[]>(countSQL)
        .all(...countBindings)
      const total = (countRow[0] as { count: number } | undefined)?.count ?? 0

      return { items: rows.map((r) => normaliseMemory(r as Parameters<typeof normaliseMemory>[0])), total }
    } catch {
      // Malformed FTS5 query — fall back to LIKE search on title and narrative
      const likeBindings: (string | number)[] = [...posBindings]
      const likePattern = `%${params.q}%`
      const likeCondition = `(m.title LIKE ? OR m.narrative LIKE ?)`
      likeBindings.push(likePattern, likePattern)

      const fallbackWhere = `WHERE ${[...posConditions, likeCondition].join(' AND ')}`
      const selectSQL = `SELECT m.* ${fromClause} ${fallbackWhere} ORDER BY m.created_at DESC LIMIT ? OFFSET ?`
      const countSQL = `SELECT COUNT(*) as count ${fromClause} ${fallbackWhere}`

      const rows = client
        .query<Record<string, unknown>, (string | number)[]>(selectSQL)
        .all(...[...likeBindings, limit, offset]) as unknown as Memory[]
      const countRow = client
        .query<{ count: number }, (string | number)[]>(countSQL)
        .all(...likeBindings)
      const total = (countRow[0] as { count: number } | undefined)?.count ?? 0

      return { items: rows.map((r) => normaliseMemory(r as Parameters<typeof normaliseMemory>[0])), total }
    }
  }

  // Non-FTS path
  const selectSQL = `SELECT m.* ${fromClause} ${whereClause} ORDER BY m.created_at DESC LIMIT ? OFFSET ?`
  const countSQL = `SELECT COUNT(*) as count ${fromClause} ${whereClause}`

  const rows = client
    .query<Record<string, unknown>, (string | number)[]>(selectSQL)
    .all(...[...posBindings, limit, offset]) as unknown as Memory[]
  const countRow = client
    .query<{ count: number }, (string | number)[]>(countSQL)
    .all(...posBindings)
  const total = (countRow[0] as { count: number } | undefined)?.count ?? 0

  return { items: rows.map((r) => normaliseMemory(r as Parameters<typeof normaliseMemory>[0])), total }
}

async function searchMemoriesPostgres(
  db: PostgresDB,
  params: SearchParams,
  limit: number,
  offset: number,
): Promise<{ items: Memory[]; total: number }> {
  // Build conditions using Drizzle's typed query builder — no raw string interpolation
  const conditions = [isNull(pgMemories.deleted_at)]

  if (params.type) conditions.push(eq(pgMemories.type, params.type))
  if (params.repo) conditions.push(eq(pgMemories.repo, params.repo))
  if (params.project) conditions.push(eq(pgMemories.project, params.project))
  if (params.branch) conditions.push(eq(pgMemories.git_branch, params.branch))
  if (params.confidence !== undefined) conditions.push(eq(pgMemories.confidence, params.confidence))

  // JSONB containment for domain and tag: use @> operator via sql template
  if (params.domain) {
    conditions.push(sql`${pgMemories.domain} @> ${sql.placeholder('domain')}::jsonb`)
  }
  if (params.tag) {
    conditions.push(sql`${pgMemories.tags} @> ${sql.placeholder('tag')}::jsonb`)
  }

  if (params.q) {
    conditions.push(
      or(
        ilike(pgMemories.title, `%${params.q}%`),
        ilike(pgMemories.narrative, `%${params.q}%`),
        ilike(pgMemories.subtitle, `%${params.q}%`),
      )!,
    )
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let query: any = db
    .select()
    .from(pgMemories)
    .$dynamic()

  if (params.file) {
    query = query.innerJoin(
      pgMemoryFiles,
      and(
        eq(pgMemoryFiles.memory_id, pgMemories.id),
        eq(pgMemoryFiles.file_path, params.file),
      )!,
    )
  }

  // Execute with placeholder values for domain/tag JSONB
  const placeholders: Record<string, unknown> = {}
  if (params.domain) placeholders['domain'] = JSON.stringify([params.domain])
  if (params.tag) placeholders['tag'] = JSON.stringify([params.tag])

  const whereCondition = and(...conditions)!

  const [rows, countRows] = await Promise.all([
    query
      .where(whereCondition)
      .orderBy(desc(pgMemories.created_at))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(pgMemories)
      .where(whereCondition),
  ])

  const items = (rows as Array<{ memories: typeof pgMemories.$inferSelect } | typeof pgMemories.$inferSelect>)
    .map((r) => {
      // When joined, drizzle returns { memories: row, memory_files: row } — unwrap
      const raw = 'memories' in r ? (r as { memories: typeof pgMemories.$inferSelect }).memories : r
      return normaliseMemory(raw as Parameters<typeof normaliseMemory>[0])
    })

  return {
    items,
    total: countRows[0]?.count ?? 0,
  }
}

// ─── File Lookup ───────────────────────────────────────────────────────────────

export async function getMemoriesByFile(
  db: AnyDB,
  filePath: string,
  repo?: string,
): Promise<Memory[]> {
  if (isPostgresDB(db)) {
    const pgDb = db as PostgresDB
    const conditions = [
      eq(pgMemoryFiles.file_path, filePath),
      isNull(pgMemories.deleted_at),
    ]
    if (repo) conditions.push(eq(pgMemoryFiles.repo, repo))

    const rows = await pgDb
      .select({ memories: pgMemories })
      .from(pgMemories)
      .innerJoin(pgMemoryFiles, eq(pgMemoryFiles.memory_id, pgMemories.id))
      .where(and(...conditions))
      .orderBy(desc(pgMemories.created_at))

    return rows.map((r) => normaliseMemory(r.memories as Parameters<typeof normaliseMemory>[0]))
  }

  // SQLite path
  const client = getRawClient(db as SQLiteDB)

  if (repo) {
    const rows = client
      .query<Record<string, unknown>, [string, string]>(
        `SELECT m.* FROM memories m
         INNER JOIN memory_files mf ON mf.memory_id = m.id
         WHERE mf.file_path = ? AND mf.repo = ? AND m.deleted_at IS NULL
         ORDER BY m.created_at DESC`,
      )
      .all(filePath, repo)
    return rows.map((r) => normaliseMemory(r as Parameters<typeof normaliseMemory>[0]))
  }

  const rows = client
    .query<Record<string, unknown>, [string]>(
      `SELECT m.* FROM memories m
       INNER JOIN memory_files mf ON mf.memory_id = m.id
       WHERE mf.file_path = ? AND m.deleted_at IS NULL
       ORDER BY m.created_at DESC`,
    )
    .all(filePath)
  return rows.map((r) => normaliseMemory(r as Parameters<typeof normaliseMemory>[0]))
}

// ─── Folder Lookup (prefix match) ─────────────────────────────────────────────

export async function getMemoriesByFolder(
  db: AnyDB,
  folderPrefix: string,
  repo?: string,
): Promise<Memory[]> {
  // Normalise: ensure trailing slash so "src/foo" doesn't match "src/foobar"
  const prefix = folderPrefix.endsWith('/') ? folderPrefix : folderPrefix + '/'

  if (isPostgresDB(db)) {
    const pgDb = db as PostgresDB
    const conditions = [
      sql`(${pgMemoryFiles.file_path} LIKE ${prefix + '%'} OR ${pgMemoryFiles.file_path} = ${folderPrefix})`,
      isNull(pgMemories.deleted_at),
    ]
    if (repo) conditions.push(eq(pgMemoryFiles.repo, repo))

    const rows = await pgDb
      .select({ memories: pgMemories })
      .from(pgMemories)
      .innerJoin(pgMemoryFiles, eq(pgMemoryFiles.memory_id, pgMemories.id))
      .where(and(...conditions))
      .orderBy(desc(pgMemories.created_at))

    // Deduplicate (a memory may reference multiple files under the same folder)
    const seen = new Set<string>()
    return rows
      .filter((r) => { const id = r.memories.id; if (seen.has(id)) return false; seen.add(id); return true })
      .map((r) => normaliseMemory(r.memories as Parameters<typeof normaliseMemory>[0]))
  }

  const client = getRawClient(db as SQLiteDB)
  const repoClause = repo ? 'AND mf.repo = ?' : ''
  const bindings: string[] = repo ? [prefix + '%', folderPrefix, repo] : [prefix + '%', folderPrefix]

  const rows = client
    .query<Record<string, unknown>, string[]>(
      `SELECT DISTINCT m.* FROM memories m
       INNER JOIN memory_files mf ON mf.memory_id = m.id
       WHERE (mf.file_path LIKE ? OR mf.file_path = ?) ${repoClause}
         AND m.deleted_at IS NULL
       ORDER BY m.created_at DESC`,
    )
    .all(...bindings)
  return rows.map((r) => normaliseMemory(r as Parameters<typeof normaliseMemory>[0]))
}

// ─── Domain Summary ────────────────────────────────────────────────────────────

export interface DomainRepoCount {
  domain: string
  repo: string
  count: number
}

export async function getDomainSummary(db: AnyDB): Promise<DomainRepoCount[]> {
  if (isPostgresDB(db)) {
    const rows = await (db as PostgresDB).execute(sql`
      SELECT
        COALESCE(domain->>0, 'other') AS domain,
        COALESCE(repo, 'other') AS repo,
        COUNT(*)::int AS count
      FROM ${pgMemories}
      WHERE deleted_at IS NULL
      GROUP BY 1, 2
      ORDER BY 1, 2
    `)
    return (rows as unknown as DomainRepoCount[])
  }

  const client = getRawClient(db as SQLiteDB)
  return client.query<DomainRepoCount, []>(
    `SELECT
       COALESCE(json_extract(domain, '$[0]'), 'other') AS domain,
       COALESCE(repo, 'other') AS repo,
       COUNT(*) AS count
     FROM memories
     WHERE deleted_at IS NULL
     GROUP BY 1, 2
     ORDER BY 1, 2`,
  ).all()
}

// ─── Linked Memories ──────────────────────────────────────────────────────────

export async function getLinkedMemories(db: AnyDB, id: string): Promise<Memory[]> {
  const source = await getMemory(db, id)
  if (!source) return []

  const linked: string[] = Array.isArray(source.linked_memories) ? source.linked_memories : []
  if (linked.length === 0) return []

  if (isPostgresDB(db)) {
    const rows = await (db as PostgresDB)
      .select()
      .from(pgMemories)
      .where(and(inArray(pgMemories.id, linked), isNull(pgMemories.deleted_at)))
    return rows.map((r) => normaliseMemory(r as Parameters<typeof normaliseMemory>[0]))
  }

  const rows = await (db as SQLiteDB)
    .select()
    .from(sqliteMemories)
    .where(and(inArray(sqliteMemories.id, linked), isNull(sqliteMemories.deleted_at)))
  return rows.map((r) => normaliseMemory(r))
}

// ─── Recent ────────────────────────────────────────────────────────────────────

export async function getRecentMemories(
  db: AnyDB,
  params: { project?: string; repo?: string; limit?: number },
): Promise<Memory[]> {
  const limit = params.limit ?? 10

  if (isPostgresDB(db)) {
    const conditions = [isNull(pgMemories.deleted_at)]
    if (params.project) conditions.push(eq(pgMemories.project, params.project))
    if (params.repo) conditions.push(eq(pgMemories.repo, params.repo))

    const rows = await (db as PostgresDB)
      .select()
      .from(pgMemories)
      .where(and(...conditions))
      .orderBy(desc(pgMemories.created_at))
      .limit(limit)
    return rows.map((r) => normaliseMemory(r as Parameters<typeof normaliseMemory>[0]))
  }

  const conditions = [isNull(sqliteMemories.deleted_at)]
  if (params.project) conditions.push(eq(sqliteMemories.project, params.project))
  if (params.repo) conditions.push(eq(sqliteMemories.repo, params.repo))

  const rows = await (db as SQLiteDB)
    .select()
    .from(sqliteMemories)
    .where(and(...conditions))
    .orderBy(desc(sqliteMemories.created_at))
    .limit(limit)
  return rows.map((r) => normaliseMemory(r))
}

// ─── Similarity (duplicate detection) ─────────────────────────────────────────

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'when', 'use',
  'uses', 'using', 'not', 'are', 'was', 'its', 'has', 'have', 'than', 'via', 'instead',
])

export function titleTokens(text: string): string[] {
  return [...new Set(
    text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  )]
}

export interface SimilarMemory {
  memory: Memory
  score: number // 0..1 token overlap with the candidate title
}

/**
 * Existing memories that look like the same fact as a candidate, best first.
 * FTS narrows the field, then title-token overlap (overlap coefficient) decides.
 * SQLite only; returns [] on Postgres.
 */
export async function findSimilarMemories(
  db: AnyDB,
  candidate: { title: string; narrative?: string | null; repo?: string | null },
  opts: { limit?: number; minScore?: number } = {},
): Promise<SimilarMemory[]> {
  if (isPostgresDB(db)) return []
  const tokens = titleTokens(candidate.title)
  if (tokens.length === 0) return []

  const client = getRawClient(db as SQLiteDB)
  // Quote every token so FTS5 syntax characters in titles can't break the query.
  const match = tokens.map((t) => `"${t}"`).join(' OR ')
  const conditions = ['m.deleted_at IS NULL', 'memories_fts MATCH ?']
  const bindings: (string | number)[] = [match]
  if (candidate.repo) {
    conditions.push('m.repo = ?')
    bindings.push(candidate.repo)
  }
  const rows = client
    .query<Record<string, unknown>, (string | number)[]>(
      `SELECT m.* FROM memories m INNER JOIN memories_fts fts ON fts.rowid = m.rowid
       WHERE ${conditions.join(' AND ')} ORDER BY rank LIMIT 20`,
    )
    .all(...bindings)

  const minScore = opts.minScore ?? 0.5
  const scored: SimilarMemory[] = []
  for (const r of rows) {
    const memory = normaliseMemory(r as Parameters<typeof normaliseMemory>[0])
    const other = new Set(titleTokens(memory.title))
    const shared = tokens.filter((t) => other.has(t)).length
    const score = shared / Math.min(tokens.length, other.size || 1)
    if (score >= minScore) scored.push({ memory, score })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, opts.limit ?? 3)
}
