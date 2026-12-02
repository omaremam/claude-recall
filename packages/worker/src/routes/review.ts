import { Hono } from 'hono'
import {
  getPendingReview,
  insertPending,
  updatePendingStatus,
  batchProcessPending,
  approvePendingAsUpdate,
  isSQLiteDB,
  type AnyDB,
} from '@recall/core'
import type { NewPendingReview } from '@recall/core'
import type { SQLiteDB } from '@recall/core'
import { notFound, validationError } from '../middleware/errors.ts'

export function reviewRouter(db: AnyDB) {
  const app = new Hono()

  if (!isSQLiteDB(db)) {
    return app.all('*', (c) => {
      return c.json({ error: 'Postgres adapter not yet supported for this route' }, 500)
    })
  }

  const sqliteDb = db as SQLiteDB

  // GET /api/review/pending
  app.get('/pending', async (c) => {
    const query = c.req.query()
    const status = (query['status'] ?? 'pending') as 'pending' | 'approved' | 'declined'

    const items = await getPendingReview(sqliteDb, {
      project: query['project'],
      repo: query['repo'],
      status,
    })
    return c.json(items)
  })

  // POST /api/review/pending
  app.post('/pending', async (c) => {
    let body: { candidates: NewPendingReview[] }
    try {
      body = await c.req.json<{ candidates: NewPendingReview[] }>()
    } catch {
      return validationError(c, 'Invalid JSON body')
    }

    if (!Array.isArray(body.candidates)) {
      return validationError(c, 'candidates must be an array')
    }

    if (body.candidates.length === 0) {
      return validationError(c, 'candidates array cannot be empty')
    }

    const items = await insertPending(sqliteDb, body.candidates)
    return c.json({ items, count: items.length }, 201)
  })

  // PATCH /api/review/:id
  app.patch('/:id', async (c) => {
    const id = c.req.param('id')

    let body: { status: 'approved' | 'declined'; edits?: Partial<NewPendingReview>; update_id?: string }
    try {
      body = await c.req.json<typeof body>()
    } catch {
      return validationError(c, 'Invalid JSON body')
    }

    if (!body.status || (body.status !== 'approved' && body.status !== 'declined')) {
      return validationError(c, 'status must be "approved" or "declined"')
    }

    try {
      if (body.status === 'approved' && body.update_id) {
        // Fold into an existing memory instead of creating a duplicate
        return c.json(await approvePendingAsUpdate(sqliteDb, id, body.update_id, body.edits))
      }
      if (body.status === 'approved') {
        // Use batchProcessPending so the memory is actually written to the memories table
        const result = await batchProcessPending(
          sqliteDb,
          [{ id, edits: body.edits }],
          [],
        )
        const saved = result.saved[0]
        if (!saved) return notFound(c)
        return c.json(saved)
      }

      const updated = await updatePendingStatus(sqliteDb, id, body.status, body.edits)
      return c.json(updated)
    } catch (err) {
      if (err instanceof Error && err.message.includes('not found')) {
        return notFound(c)
      }
      throw err
    }
  })

  // POST /api/review/batch
  app.post('/batch', async (c) => {
    let body: {
      approvals: Array<{ id: string; edits?: Partial<NewPendingReview> }>
      declines: string[]
    }
    try {
      body = await c.req.json<typeof body>()
    } catch {
      return validationError(c, 'Invalid JSON body')
    }

    if (!Array.isArray(body.approvals)) {
      return validationError(c, 'approvals must be an array')
    }
    if (!Array.isArray(body.declines)) {
      return validationError(c, 'declines must be an array')
    }

    const result = await batchProcessPending(sqliteDb, body.approvals, body.declines)
    return c.json(result)
  })

  return app
}
