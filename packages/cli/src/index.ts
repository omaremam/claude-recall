#!/usr/bin/env bun
import { start } from './commands/start.ts'
import { stop } from './commands/stop.ts'
import { status } from './commands/status.ts'
import { migrate } from './commands/migrate.ts'
import { setup } from './commands/setup.ts'
import { exportCmd } from './commands/export.ts'
import { importCmd } from './commands/import.ts'
import { hookCmd } from './commands/hook.ts'
import { integrate } from './commands/integrate.ts'

const [, , command, ...args] = process.argv

const commands: Record<string, () => Promise<void>> = {
  start,
  stop,
  status,
  migrate,
  setup,
  export: exportCmd,
  import: () => importCmd(args),
  hook: () => hookCmd(args),
  integrate,
  // Stdio MCP server used by Claude Code (`claude mcp add recall -- recall mcp`).
  mcp: async () => { await import('@recall/mcp') },
}

const cmd = commands[command]
if (!cmd) {
  console.log(`recall <command>
Commands: ${Object.keys(commands).join(', ')}`)
  process.exit(1)
}

await cmd()
