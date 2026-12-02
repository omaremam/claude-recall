import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import * as schema from '../schema/sqlite.ts'
import { initDatabase } from '../init.ts'
import {
  insertMemory,
  getMemory,
  searchMemories,
  softDeleteMemory,
  getMemoriesByFile,
  updateMemory,
} from '../operations/memories.ts'
import { insertPending, batchProcessPending, approvePendingAsUpdate } from '../operations/pending.ts'
import { findSimilarMemories, getMemoryByIdOrPrefix } from '../operations/memories.ts'
import { detectScope } from '../scope.ts'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join, basename } from 'path'
import { loadConfig } from '../config.ts'
import type { SQLiteAdapter } from '../adapters/sqlite.ts'
import type { NewMemory, NewPendingReview } from '../schema/types.ts'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeInMemoryAdapter(): SQLiteAdapter {
  const raw = new Database(':memory:')
  raw.exec('PRAGMA journal_mode = WAL')
  raw.exec('PRAGMA foreign_keys = ON')
  const db = drizzle(raw, { schema })
  return {
    db,
    raw,
    close() {
      raw.close()
    },
  }
}

const sampleMemory: NewMemory = {
  type: 'decision',
  domain: ['backend', 'database'],
  title: 'Use SQLite for local storage',
  subtitle: 'Chosen over DuckDB',
  narrative:
    'We evaluated multiple embedded databases and decided SQLite is the best fit for local recall storage due to its FTS5 support and zero-config setup.',
  facts: ['SQLite has FTS5 built-in', 'No separate server needed'],
  project: 'recall',
  repo: 'claude-recall',
  files: ['packages/core/src/adapters/sqlite.ts'],
  tags: ['sqlite', 'architecture'],
  git_branch: 'main',
  confidence: 3,
  linked_memories: [],
  session_id: 'sess-001',
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('memories', () => {
  let adapter: SQLiteAdapter

  beforeAll(async () => {
    adapter = makeInMemoryAdapter()
    const config = loadConfig()
    await initDatabase(adapter, config)
  })

  afterAll(() => {
    adapter.close()
  })

  it('update with files ignores unknown columns and stores arrays as JSON', async () => {
    const m = await insertMemory(adapter.db, { ...sampleMemory, files: [] })
    const updated = await updateMemory(adapter.db, m.id, {
      files: ['a.ts'],
      domain: ['api'],
      ['title = (select sqlite_version()), narrative' as 'title']: 'x',
    })
    expect(updated.title).toBe(sampleMemory.title)
    expect(updated.domain).toEqual(['api'])
    expect(updated.files).toEqual(['a.ts'])
  })

  it('findSimilarMemories flags near-duplicate titles and survives FTS syntax', async () => {
    await insertMemory(adapter.db, {
      ...sampleMemory, repo: 'dup-repo', files: [],
      title: 'Tortoise ORM multi-table OR requires raw SQL',
    })
    const hits = await findSimilarMemories(adapter.db, {
      title: 'Tortoise ORM cannot do multi-table OR - use raw SQL', repo: 'dup-repo',
    })
    expect(hits.length).toBe(1)
    expect(hits[0]!.score).toBeGreaterThanOrEqual(0.5)
    const none = await findSimilarMemories(adapter.db, { title: 'Unrelated "quoted" AND-NOT* thing', repo: 'dup-repo' })
    expect(none.length).toBe(0)
  })

  it('approvePendingAsUpdate folds a candidate into an existing memory', async () => {
    const existing = await insertMemory(adapter.db, {
      ...sampleMemory, repo: 'merge-repo', files: ['a.py'], tags: ['orm'],
    })
    const [p] = await insertPending(adapter.db as never, [{
      type: 'discovery', title: 'Newer wording', narrative: 'Better why', repo: 'merge-repo',
      files: ['b.py'], tags: ['sql'],
    }])
    const updated = await approvePendingAsUpdate(adapter.db as never, p!.id, existing.id)
    expect(updated.id).toBe(existing.id)
    expect(updated.title).toBe('Newer wording')
    expect(updated.files).toEqual(['a.py', 'b.py'])
    expect(updated.tags).toEqual(['orm', 'sql'])
    const byB = await getMemoriesByFile(adapter.db, 'b.py', 'merge-repo')
    expect(byB.map((m) => m.id)).toContain(existing.id)
  })

  it('detectScope falls back to the folder name when there is no git remote', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recall-scope-'))
    expect(detectScope(dir).repo).toBe(basename(dir))
  })

  it('getMemoryByIdOrPrefix resolves the 8-char ids shown in the index', async () => {
    const m = await insertMemory(adapter.db, { ...sampleMemory, files: [] })
    expect((await getMemoryByIdOrPrefix(adapter.db, m.id.slice(0, 8)))?.id).toBe(m.id)
    expect((await getMemoryByIdOrPrefix(adapter.db, m.id))?.id).toBe(m.id)
    expect(await getMemoryByIdOrPrefix(adapter.db, 'zz')).toBeNull()
  })

  it('insert and get round-trip', async () => {
    const inserted = await insertMemory(adapter.db, sampleMemory)

    expect(inserted.id).toBeTruthy()
    expect(inserted.title).toBe(sampleMemory.title)
    expect(inserted.type).toBe('decision')
    expect(inserted.narrative).toBe(sampleMemory.narrative)
    expect(inserted.confidence).toBe(3)

    const fetched = await getMemory(adapter.db, inserted.id)
    expect(fetched).not.toBeNull()
    expect(fetched!.id).toBe(inserted.id)
    expect(fetched!.title).toBe(sampleMemory.title)
  })

  it('searchMemories — full text search with FTS5', async () => {
    // Insert a second distinct memory to verify filtering (no overlapping files)
    await insertMemory(adapter.db, {
      ...sampleMemory,
      id: undefined,
      title: 'Use Postgres for production deployments',
      narrative: 'For cloud deployments we chose Postgres with pgvector extension.',
      tags: ['postgres', 'production'],
      files: ['packages/core/src/adapters/postgres.ts'],
    })

    // Search for "SQLite" — should match first memory
    const result = await searchMemories(adapter.db, { q: 'SQLite' })
    expect(result.total).toBeGreaterThanOrEqual(1)
    const titles = result.items.map((m) => m.title)
    expect(titles.some((t) => t.includes('SQLite'))).toBe(true)

    // Search for "pgvector" — should match the second memory
    const result2 = await searchMemories(adapter.db, { q: 'pgvector' })
    expect(result2.total).toBeGreaterThanOrEqual(1)
    expect(result2.items[0]?.narrative).toContain('pgvector')
  })

  it('searchMemories — file-based lookup', async () => {
    // The first inserted memory has files: ['packages/core/src/adapters/sqlite.ts']
    const result = await searchMemories(adapter.db, {
      file: 'packages/core/src/adapters/sqlite.ts',
    })
    expect(result.total).toBeGreaterThanOrEqual(1)
    const titles = result.items.map((m) => m.title)
    expect(titles.some((t) => t.includes('SQLite'))).toBe(true)
    // The postgres-adapter file should NOT appear here
    expect(titles.every((t) => !t.includes('Postgres'))).toBe(true)
  })

  it('getMemoriesByFile', async () => {
    const rows = await getMemoriesByFile(
      adapter.db,
      'packages/core/src/adapters/sqlite.ts',
      'claude-recall',
    )
    expect(rows.length).toBeGreaterThanOrEqual(1)
    const titles = rows.map((m) => m.title)
    expect(titles.some((t) => t.includes('SQLite'))).toBe(true)
  })

  it('softDeleteMemory — filtered from search', async () => {
    const mem = await insertMemory(adapter.db, {
      ...sampleMemory,
      id: undefined,
      title: 'Temporary decision to be deleted',
      tags: ['to-delete'],
    })

    // Verify it shows up in search
    const before = await searchMemories(adapter.db, { q: 'Temporary decision' })
    expect(before.total).toBeGreaterThanOrEqual(1)

    // Soft delete it
    await softDeleteMemory(adapter.db, mem.id)

    // Should not appear in search now
    const after = await searchMemories(adapter.db, { q: 'Temporary decision' })
    const ids = after.items.map((m) => m.id)
    expect(ids).not.toContain(mem.id)
  })

  it('batchProcessPending — approve one, decline one', async () => {
    const pending1: NewPendingReview = {
      session_id: 'sess-batch',
      type: 'feature',
      domain: ['frontend'],
      title: 'Add dark mode toggle',
      subtitle: null,
      narrative: 'Implemented dark mode toggle using CSS variables.',
      facts: ['Uses prefers-color-scheme media query'],
      project: 'recall',
      repo: 'claude-recall',
      files: ['packages/cli/src/ui.ts'],
      tags: ['ui', 'dark-mode'],
      git_branch: 'feature/dark-mode',
    }

    const pending2: NewPendingReview = {
      session_id: 'sess-batch',
      type: 'change',
      domain: ['backend'],
      title: 'Dropped unused Redis dependency',
      subtitle: null,
      narrative: 'Removed Redis since we are using SQLite for caching.',
      facts: [],
      project: 'recall',
      repo: 'claude-recall',
      files: [],
      tags: ['refactor'],
      git_branch: 'feature/dark-mode',
    }

    const inserted = await insertPending(adapter.db, [pending1, pending2])
    expect(inserted.length).toBe(2)

    const id1 = inserted[0]!.id
    const id2 = inserted[1]!.id

    const result = await batchProcessPending(
      adapter.db,
      [{ id: id1 }], // approve first
      [id2],          // decline second
    )

    expect(result.saved.length).toBe(1)
    expect(result.declined).toBe(1)

    const savedMemory = result.saved[0]!
    expect(savedMemory.title).toBe('Add dark mode toggle')
    expect(savedMemory.type).toBe('feature')

    // Verify the approved memory appears in regular search
    const searchResult = await searchMemories(adapter.db, { project: 'recall', repo: 'claude-recall' })
    const ids = searchResult.items.map((m) => m.id)
    expect(ids).toContain(savedMemory.id)
  })
})
