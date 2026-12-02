import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { homedir } from 'os'
import { fileURLToPath } from 'url'

function getClaudeSettingsPath(): string {
  return join(homedir(), '.claude', 'settings.json')
}

function loadJsonFile<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback
  try {
    const raw = readFileSync(filePath, 'utf-8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function findIntegrationsDir(): string {
  const thisDir = dirname(fileURLToPath(import.meta.url))
  // packages/cli/src/commands -> packages/cli -> packages -> root
  const root = resolve(thisDir, '..', '..', '..', '..')
  const intDir = join(root, 'integrations', 'claude-code')
  if (existsSync(intDir)) return intDir
  throw new Error(`Cannot find integrations/claude-code directory (looked at ${intDir})`)
}

interface McpServerConfig {
  command: string
  args?: string[]
  env?: Record<string, string>
}

interface HookEntry {
  type: string
  command: string
  timeout?: number
}

interface HookMatcher {
  matcher?: string
  hooks: HookEntry[]
}

interface ClaudeSettings {
  mcpServers?: Record<string, McpServerConfig>
  hooks?: Record<string, HookMatcher[]>
  [key: string]: unknown
}

export async function integrate(): Promise<void> {
  const settingsPath = getClaudeSettingsPath()
  const settingsDir = dirname(settingsPath)

  if (!existsSync(settingsDir)) {
    mkdirSync(settingsDir, { recursive: true })
  }

  const settings = loadJsonFile<ClaudeSettings>(settingsPath, {})

  const integrationsDir = findIntegrationsDir()

  // Load MCP config from integrations
  const mcpConfig = loadJsonFile<{ mcpServers?: Record<string, McpServerConfig> }>(
    join(integrationsDir, 'mcp.json'),
    {},
  )

  // Load hooks config from integrations
  const hooksConfig = loadJsonFile<{ hooks?: Record<string, HookMatcher[]> }>(
    join(integrationsDir, 'hooks.json'),
    {},
  )

  // Claude Code does not read MCP servers from settings.json; register via its CLI.
  // Point at this checkout with bun so `recall` doesn't need to be on PATH.
  const cliEntry = resolve(integrationsDir, '..', '..', 'packages', 'cli', 'src', 'index.ts')
  void mcpConfig
  const add = Bun.spawnSync(['claude', 'mcp', 'add', '--scope', 'user', 'recall', '--', 'bun', cliEntry, 'mcp'])
  const mcpOk = add.exitCode === 0 || add.stderr.toString().includes('already exists')
  if (!mcpOk) {
    console.warn(`Could not register MCP server automatically. Run:\n  claude mcp add --scope user recall -- bun ${cliEntry} mcp`)
  }

  // Hook command also via bun + absolute path, for the same reason.
  for (const matchers of Object.values(hooksConfig.hooks ?? {})) {
    for (const m of matchers) for (const h of m.hooks) {
      h.command = h.command.replace(/^recall /, `bun ${cliEntry} `)
    }
  }

  // Install the session-wrap skill.
  const skillDst = join(homedir(), '.claude', 'skills', 'session-wrap')
  mkdirSync(skillDst, { recursive: true })
  copyFileSync(join(integrationsDir, 'skills', 'session-wrap', 'SKILL.md'), join(skillDst, 'SKILL.md'))

  // Merge hooks — append new hooks, don't duplicate
  if (hooksConfig.hooks) {
    settings.hooks = settings.hooks ?? {}

    for (const [eventName, matchers] of Object.entries(hooksConfig.hooks)) {
      // Replace any earlier Recall hook entries (so re-running integrate updates matchers).
      const isRecall = (cmd: string) => / hook (session-start|pre-compact)$/.test(cmd)
      const existing = (settings.hooks[eventName] ?? []).filter(
        (m) => !m.hooks.some((h) => isRecall(h.command)),
      )
      existing.push(...matchers)

      settings.hooks[eventName] = existing
    }
  }

  writeFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf-8')
  console.log('Recall integrated into Claude Code settings.')
  console.log(`  MCP server: recall ${mcpOk ? '(registered)' : '(manual step needed, see above)'}`)
  console.log(`  Hooks: SessionStart + PreCompact -> bun ${cliEntry} hook ...`)
  console.log(`  Skill: ${skillDst}/SKILL.md`)
  console.log('Restart Claude Code to pick these up.')
}
