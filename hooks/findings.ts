// Pure rules of the Bugs tab: findings noted for later, by Claude through the
// note_finding tool or by the person.
import type { Finding, Severity } from '../types'

export const SEVERITY_OPTIONS: readonly { value: Severity; label: string }[] = [
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
]

export const isSeverity = (value: unknown): value is Severity => value === 'high' || value === 'medium' || value === 'low'

export function newFindingId(findings: readonly Finding[]): string {
  const used = findings.map(f => Number(/^f(\d+)$/.exec(f.id)?.[1] ?? 0))
  return `f${Math.max(0, ...used) + 1}`
}

// The note_finding tool's input, checked; a string says what is wrong.
export function findingInput(input: Record<string, unknown>): { title: string; detail: string; location: string; severity: Severity } | string {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (title === '') return 'A finding needs a title.'
  return {
    title,
    detail: typeof input.detail === 'string' ? input.detail.trim() : '',
    location: typeof input.location === 'string' ? input.location.trim() : '',
    severity: isSeverity(input.severity) ? input.severity : 'medium',
  }
}

// The task a finding becomes: its title, and its detail and place as the description.
export function findingTask(f: Finding): { subject: string; description: string } {
  const parts = [f.detail, f.location !== '' ? `Where: ${f.location}` : '', `From finding ${f.id} (${f.severity}) on the project board.`]
  return { subject: f.title, description: parts.filter(p => p !== '').join('\n\n') }
}

// The order the tab lists open findings in: high first, then by when noted.
export function byUrgency(findings: readonly Finding[]): Finding[] {
  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 }
  return findings
    .map((f, at) => ({ f, at }))
    .sort((a, b) => rank[a.f.severity] - rank[b.f.severity] || a.at - b.at)
    .map(x => x.f)
}

export const NOTE_FINDING_SPEC = {
  name: 'note_finding',
  title: 'Note a finding',
  whenToUse: 'When you notice a bug or problem outside the current task that should be fixed later: note it on the board instead of fixing it now or only mentioning it in chat.',
  searchHint: 'note bug problem finding for later project board',
  description:
    "Notes a bug or problem you found while working, to fix later, on this session's project board, without stopping the current work. The person sees it in the board's Bugs tab and may turn it into a task. Use it for something outside the current task that should not be lost.",
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'One line: what is wrong.' },
      detail: { type: 'string', description: 'What you saw, how to reproduce it, what it affects.' },
      location: { type: 'string', description: 'Where: file:line, a URL, a command, a log query.' },
      severity: { type: 'string', enum: ['low', 'medium', 'high'], description: 'How much it hurts; medium when unsure.' },
    },
    required: ['title'],
  },
} as const
