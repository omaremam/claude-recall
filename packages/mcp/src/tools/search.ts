import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { searchMemories, getMemoryByIdOrPrefix, getMemoriesByFile, getLinkedMemories } from '@recall/core'
import { formatMemory, MEMORY_TYPE_VALUES } from '../types.js'
import type { Memory } from '../types.js'
import { getDb, guarded, text } from '../store.js'

function formatMemoryList(items: Memory[]): string {
  if (items.length === 0) return 'No memories found.'
  return items.map(formatMemory).join('\n\n---\n\n')
}

export function registerSearchTools(server: McpServer): void {
  server.tool(
    'recall_search',
    'Full-text search over memories. Use when you know a keyword, topic, or concept to search for. For file-specific context use recall_by_file; for session start use recall_context.',
    {
      query: z.string().describe('Search query text'),
      type: z.enum(MEMORY_TYPE_VALUES).optional().describe('Filter by memory type'),
      repo: z.string().optional().describe('Filter by repository'),
      project: z.string().optional().describe('Filter by project'),
      tag: z.string().optional().describe('Filter by tag'),
      domain: z.string().optional().describe('Filter by domain'),
      limit: z.number().int().positive().optional().describe('Max results (default 20)'),
    },
    ({ query, type, repo, project, tag, domain, limit }) => guarded(async () => {
      const { items } = await searchMemories(await getDb(), {
        q: query, type, repo, project, tag, domain, limit: limit ?? 20,
      })
      return text(formatMemoryList(items))
    }),
  )

  server.tool(
    'recall_get',
    'Fetch the full text of one or more memories by ID. Accepts the short 8-character IDs shown in the session-start index.',
    { ids: z.array(z.string()).min(1).describe('Array of memory IDs to fetch') },
    ({ ids }) => guarded(async () => {
      const db = await getDb()
      const parts: string[] = []
      for (const id of ids) {
        const m = await getMemoryByIdOrPrefix(db, id)
        parts.push(m ? formatMemory(m) : `❌ Memory ${id}: not found`)
      }
      return text(parts.join('\n\n---\n\n'))
    }),
  )

  server.tool(
    'recall_recent',
    'Get the most recently saved memories, newest first. Use to quickly see what was worked on last.',
    {
      project: z.string().optional().describe('Filter by project'),
      repo: z.string().optional().describe('Filter by repository'),
      limit: z.number().int().positive().optional().describe('Max results (default 10)'),
    },
    ({ project, repo, limit }) => guarded(async () => {
      const { items } = await searchMemories(await getDb(), { project, repo, limit: limit ?? 10 })
      return text(formatMemoryList(items))
    }),
  )

  server.tool(
    'recall_by_file',
    'Get all memories associated with a specific file. Use when opening or working on a file to surface its history.',
    {
      path: z.string().describe('File path to look up memories for'),
      repo: z.string().optional().describe('Repository name for scoping'),
    },
    ({ path, repo }) => guarded(async () => {
      const items = await getMemoriesByFile(await getDb(), path, repo)
      return text(items.length ? formatMemoryList(items) : `No memories found for ${path}`)
    }),
  )

  server.tool(
    'recall_by_tag',
    'Get memories matching given tags.',
    { tags: z.array(z.string()).min(1).describe('Tags to search for') },
    ({ tags }) => guarded(async () => {
      const db = await getDb()
      const seen = new Map<string, Memory>()
      for (const tag of tags) {
        const { items } = await searchMemories(db, { tag, limit: 50 })
        for (const m of items) seen.set(m.id, m)
      }
      return text(formatMemoryList([...seen.values()]))
    }),
  )

  server.tool(
    'recall_linked',
    'Get memories linked to a given memory.',
    { id: z.string().describe('Memory ID to get linked memories for') },
    ({ id }) => guarded(async () => {
      const items = await getLinkedMemories(await getDb(), id)
      return text(items.length ? formatMemoryList(items) : `No memories linked to ${id}`)
    }),
  )
}
