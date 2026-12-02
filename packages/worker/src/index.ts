import { createApp } from './app.ts'
import { loadConfig } from '@recall/core'

const config = loadConfig()
const { app, adapter } = await createApp()

const server = Bun.serve({
  port: config.workerPort,
  // Loopback only by default; set workerHost (or RECALL_HOST) to expose it.
  hostname: process.env['RECALL_HOST'] ?? config.workerHost ?? '127.0.0.1',
  fetch: app.fetch,
})

console.log(`Recall worker running on http://${server.hostname}:${server.port}`)

// Graceful shutdown
process.on('SIGTERM', async () => {
  await adapter.close()
  process.exit(0)
})
