import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { loadConfig, getDatabase, initDatabase } from '@recall/core'
import { memoriesRouter } from './routes/memories.ts'
import { reviewRouter } from './routes/review.ts'
import { metaRouter } from './routes/meta.ts'
import { errorHandler, notFound } from './middleware/errors.ts'

export async function createApp() {
  const config = loadConfig()
  const adapter = await getDatabase(config)
  await initDatabase(adapter, config)

  const db = adapter.db

  const app = new Hono()

  // Only the dashboard may call the API from a browser. A wildcard origin let
// any web page read memories or plant ones that get injected into sessions.
  const allowedOrigins = [
    `http://localhost:${config.dashboardPort}`,
    `http://127.0.0.1:${config.dashboardPort}`,
  ]
  app.use('*', cors({ origin: (origin) => (allowedOrigins.includes(origin) ? origin : null) }))
  // Non-browser clients (MCP server, hook, CLI) send no Origin header.
  app.use('*', async (c, next) => {
    const origin = c.req.header('origin')
    if (origin && !allowedOrigins.includes(origin)) return c.json({ error: 'Forbidden origin' }, 403)
    await next()
  })
  app.use('*', logger())

  // Mount routes
  app.route('/api/memories', memoriesRouter(db))
  app.route('/api/review', reviewRouter(db))
  app.route('/api', metaRouter(db, config.workerPort))

  // Global 404 handler
  app.notFound(notFound)

  // Global error handler
  app.onError(errorHandler)

  return { app, adapter }
}
