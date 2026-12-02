import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { mkdirSync, existsSync } from 'fs'
import { join } from 'path'
import type { RecallConfig } from '../config.ts'
import * as schema from '../schema/sqlite.ts'

export type SQLiteDB = ReturnType<typeof drizzle<typeof schema>>

export interface SQLiteAdapter {
  db: SQLiteDB
  raw: Database
  close(): void
}

export function isSQLiteDB(db: object): db is SQLiteDB {
  return '$client' in db
}

export function createSQLiteAdapter(config: RecallConfig, dbPath?: string): SQLiteAdapter {
  const dataDir = join(config.dataDir, 'data')
  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true })
  }

  const resolvedPath = dbPath ?? join(dataDir, 'recall.db')
  const raw = new Database(resolvedPath)

  raw.exec('PRAGMA journal_mode = WAL')
  raw.exec('PRAGMA foreign_keys = ON')
  // MCP server, hook, CLI and dashboard worker may all open the file at once.
  raw.exec('PRAGMA busy_timeout = 5000')

  const db = drizzle(raw, { schema })

  return {
    db,
    raw,
    close() {
      raw.close()
    },
  }
}
