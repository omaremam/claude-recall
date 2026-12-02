import type { Memory } from '@recall/core'

export type { Memory }

// Re-export MemoryType for use across tools
export const MEMORY_TYPE_VALUES = [
  'decision',
  'discovery',
  'bugfix',
  'feature',
  'change',
  'refactor',
] as const

export type MemoryType = (typeof MEMORY_TYPE_VALUES)[number]

const TYPE_EMOJI: Record<MemoryType, string> = {
  decision: '⚖️',
  discovery: '🔵',
  bugfix: '🔴',
  feature: '🟣',
  change: '✅',
  refactor: '🔄',
}

const CONFIDENCE_DOTS = ['', '●○○', '●●○', '●●●'] as const

export function formatMemory(m: Memory): string {
  const emoji = TYPE_EMOJI[m.type as MemoryType] ?? '📝'
  const confidence = CONFIDENCE_DOTS[m.confidence ?? 2] ?? ''
  const domains = Array.isArray(m.domain) ? m.domain.join(', ') : ''
  const tags = Array.isArray(m.tags) && m.tags.length > 0 ? `[${m.tags.join(', ')}]` : ''

  const ageInDays = Math.floor((Date.now() - new Date(m.created_at).getTime()) / 86_400_000)
  const staleWarning = ageInDays > 180 ? ' ⚠️ LIKELY STALE' : ageInDays > 60 ? ' (~may be stale)' : ''

  const lines: string[] = [
    `${emoji} **${m.title}** ${confidence}`,
    m.subtitle ? `*${m.subtitle}*` : '',
    `> ${m.narrative}`,
    Array.isArray(m.facts) && m.facts.length > 0 ? m.facts.map((f: string) => `- ${f}`).join('\n') : '',
    `📁 ${m.repo ?? 'unknown'} · ${m.git_branch ?? 'unknown'} ${domains} ${tags}`,
    `📅 ${ageInDays}d ago${staleWarning}`,
  ]

  return lines.filter(Boolean).join('\n')
}
