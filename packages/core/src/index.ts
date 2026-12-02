// Config
export { loadConfig, saveConfig } from './config.ts'
export type { RecallConfig } from './config.ts'

// Schema — SQLite (canonical)
export { memories, pendingReview, memoryFiles } from './schema/sqlite.ts'

// Schema — Postgres
export {
  memories as pgMemories,
  pendingReview as pgPendingReview,
  memoryFiles as pgMemoryFiles,
} from './schema/postgres.ts'

// Types
export type {
  Memory,
  NewMemory,
  PendingReview,
  NewPendingReview,
  MemoryFile,
  Domain,
  MemoryType,
} from './schema/types.ts'
export { DOMAINS, MEMORY_TYPES, normaliseMemory, normalisePendingReview } from './schema/types.ts'

// Adapters
export { getDatabase } from './adapters/index.ts'
export { createSQLiteAdapter, isSQLiteDB } from './adapters/sqlite.ts'
export { createPostgresAdapter } from './adapters/postgres.ts'
export type { DatabaseAdapter, SQLiteAdapter, SQLiteDB, PostgresAdapter, PostgresDB } from './adapters/index.ts'

// Init
export { initDatabase } from './init.ts'

// Operations — memories
export {
  insertMemory,
  getMemory,
  getMemoryByIdOrPrefix,
  updateMemory,
  softDeleteMemory,
  searchMemories,
  getMemoriesByFile,
  getMemoriesByFolder,
  getLinkedMemories,
  getRecentMemories,
  getDomainSummary,
  findSimilarMemories,
  titleTokens,
} from './operations/memories.ts'
export type { SearchParams, AnyDB, DomainRepoCount, SimilarMemory } from './operations/memories.ts'

// Operations — pending
export {
  insertPending,
  getPendingReview,
  updatePendingStatus,
  batchProcessPending,
  approvePendingAsUpdate,
} from './operations/pending.ts'

// Scope
export { detectScope } from './scope.ts'
export type { Scope } from './scope.ts'

