import { loadConfig, getDatabase, initDatabase, isSQLiteDB, type AnyDB, type SQLiteDB } from '@recall/core'

// The MCP server opens the database itself, so no HTTP worker has to be running.
// The worker is only needed for the dashboard.
let dbPromise: Promise<AnyDB> | null = null

export function getDb(): Promise<AnyDB> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const config = loadConfig()
      const adapter = await getDatabase(config)
      await initDatabase(adapter, config)
      return adapter.db as AnyDB
    })()
    dbPromise.catch(() => { dbPromise = null })
  }
  return dbPromise
}

export async function getSqliteDb(): Promise<SQLiteDB> {
  const db = await getDb()
  if (!isSQLiteDB(db)) throw new Error('Review (staging/approving memories) currently requires the SQLite adapter.')
  return db as SQLiteDB
}

export type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean }

export function text(t: string): ToolResult {
  return { content: [{ type: 'text', text: t }] }
}

/** Run a tool body and turn thrown errors into a readable tool error. */
export async function guarded(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { content: [{ type: 'text', text: `Error: ${msg}` }], isError: true }
  }
}
