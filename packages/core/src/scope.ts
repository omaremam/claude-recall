import { basename } from 'path'

export interface Scope {
  repo: string
  branch: string
}

function git(args: string[], cwd: string): string {
  try {
    const p = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'ignore' })
    return p.exitCode === 0 ? p.stdout.toString().trim() : ''
  } catch {
    return ''
  }
}

/**
 * Resolve the repo/branch a session belongs to.
 * repo: name from `origin` remote, else the git top-level folder name, else the
 * cwd folder name. Never empty: an empty repo used to drop the filter entirely
 * and surface every project's memories.
 */
export function detectScope(cwd: string = process.cwd()): Scope {
  const remote = git(['remote', 'get-url', 'origin'], cwd)
  const fromRemote = remote.match(/[/:]([^/:]+?)(?:\.git)?\/?$/)?.[1] ?? ''
  const topLevel = git(['rev-parse', '--show-toplevel'], cwd)
  const repo = fromRemote || (topLevel ? basename(topLevel) : '') || basename(cwd) || 'unknown'
  const branch = git(['branch', '--show-current'], cwd)
  return { repo, branch }
}
