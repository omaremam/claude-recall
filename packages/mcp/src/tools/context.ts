import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { searchMemories, detectScope } from '@recall/core'
import { formatMemory } from '../types.js'
import { getDb, guarded, text } from '../store.js'

export function registerContextTools(server: McpServer): void {
  server.tool(
    'recall_context',
    'Get recent memories for the current repo (defaults to the repo/branch of the working directory). Memories from the current branch come first, then the rest of the repo.',
    {
      project: z.string().optional().describe('Filter by project'),
      repo: z.string().optional().describe('Repository (default: detected from the working directory)'),
      branch: z.string().optional().describe('Branch to prioritise (default: current branch)'),
      limit: z.number().int().positive().optional().describe('Number of memories (default 10)'),
    },
    ({ project, repo, branch, limit }) => guarded(async () => {
      const scope = detectScope()
      const r = repo ?? scope.repo
      const b = branch ?? scope.branch
      const n = limit ?? 10
      const db = await getDb()
      const onBranch = b ? (await searchMemories(db, { repo: r, branch: b, project, limit: n })).items : []
      const rest = (await searchMemories(db, { repo: r, project, limit: n })).items
        .filter((m) => !onBranch.some((o) => o.id === m.id))
      const items = [...onBranch, ...rest].slice(0, n)
      const header = `## Recent Memories (repo: ${r}${b ? `, branch: ${b}` : ''})`
      return text(items.length ? `${header}\n${items.map(formatMemory).join('\n\n---\n\n')}` : `${header}\n*No memories yet.*`)
    }),
  )
}
