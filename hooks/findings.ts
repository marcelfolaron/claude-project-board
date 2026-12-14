// Pure rules of the Bugs tab: findings noted for later, by Claude through the
// note_finding tool or by the person.
import type { Finding, Severity, TaskRow } from '../types'
import { holdsEveryWord } from './decisions'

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

export const isClosed = (f: Finding): boolean => f.status === 'fixed' || f.status === 'dismissed'

export type CloseOutcome = 'fixed' | 'not_a_bug'

// The close_finding tool's input, checked; a string says what is wrong.
export function closeInput(input: Record<string, unknown>): { id: string; outcome: CloseOutcome; note: string } | string {
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (!/^f\d+$/.test(id)) return 'Give the id of the finding to close, as the Bugs tab shows it (f3).'
  if (input.outcome !== 'fixed' && input.outcome !== 'not_a_bug') return 'Say how it closes: outcome fixed or not_a_bug.'
  const note = typeof input.note === 'string' ? input.note.trim() : ''
  if (note === '') return 'Say why it closes in note: the PR or commit that fixed it, or why it is not a bug.'
  return { id, outcome: input.outcome, note }
}

// A finding closed: fixed, or dismissed as not a bug, with who and why.
export function closedFinding(f: Finding, outcome: CloseOutcome, note: string, by: Finding['closedBy'], at: string): Finding {
  return { ...f, status: outcome === 'fixed' ? 'fixed' : 'dismissed', closedBy: by, closeNote: note, closedAt: at }
}

// A finding opened again: no task, nothing of its close left.
export function reopenedFinding(f: Finding): Finding {
  return { ...f, status: 'open', taskId: null, closedBy: '', closeNote: '', closedAt: '' }
}

// The tasked findings whose task is completed close as fixed, by their task.
// A task that is gone from the list (deleted) closes nothing.
export function closedByTasks(findings: readonly Finding[], tasks: readonly Pick<TaskRow, 'id' | 'status'>[], at: string): { findings: Finding[]; closed: Finding[] } {
  const done = new Set(tasks.filter(t => t.status === 'completed').map(t => t.id))
  const closed: Finding[] = []
  const next = findings.map(f => {
    if (f.status !== 'tasked' || f.taskId === null || !done.has(f.taskId)) return f
    const c = closedFinding(f, 'fixed', `task #${f.taskId} was completed`, 'task', at)
    closed.push(c)
    return c
  })
  return { findings: next, closed }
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

export const CLOSE_FINDING_SPEC = {
  name: 'close_finding',
  title: 'Close a finding',
  // Loaded with the session's tools: a session that fixes a noted bug must see it to close it.
  isDeferred: false,
  whenToUse: "When a finding on the board's Bugs tab is fixed (its PR merged or its commit landed), or you found it is not a bug: close it with the reason.",
  searchHint: 'close fixed bug finding project board',
  description:
    "Closes a finding (a bug noted on this session's project board, open or made a task) as fixed or as not a bug, with a note saying why: the PR or commit that fixed it, or why it is not a bug. The person sees the close and the note in the board's Bugs tab and can reopen it. A finding that was made a task also closes by itself, as fixed, when its task is completed.",
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The finding, as the Bugs tab names it: f3.' },
      outcome: { type: 'string', enum: ['fixed', 'not_a_bug'], description: 'fixed: a change fixed it. not_a_bug: it is no bug, or no longer happens without a change.' },
      note: { type: 'string', description: 'Why it closes: the PR or commit that fixed it, or what shows it is not a bug.' },
    },
    required: ['id', 'outcome', 'note'],
  },
} as const

// Claude's search of the Bugs tab: the definition lists the high findings and
// as many others as its size leaves room for, and counts the rest.
export const SEARCH_FINDINGS_SPEC = {
  name: 'search_findings',
  title: 'Search findings',
  // Deferred: its schema costs nothing until it is loaded; the definition
  // names it wherever it counts findings it does not list.
  isDeferred: true,
  whenToUse: 'To read the findings the board counts or names only by title, and before you note a finding that may be noted already.',
  searchHint: 'search find bug finding project board',
  description:
    "Searches the findings on this session's project board (the Bugs tab: bugs and problems noted to fix later): open, made a task, fixed or not a bug. Every word of the query must appear in its id, severity, status, title, detail or place; a query that is one id (f12) gives that finding in full, with its detail. Each result says its status and severity.",
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Words the finding holds, such as "open high timeout", or one id, such as "f12".' } },
    required: ['query'],
  },
} as const

const STATUS_WORDS: Record<Finding['status'], string> = { open: 'open', tasked: 'made a task', fixed: 'fixed', dismissed: 'not a bug' }

// Whether a query is one finding id: f12.
export const isFindingId = (query: string): boolean => /^f\d+$/i.test(query.trim())

// The findings that hold every word of the query, in the order noted; a query
// that is one id finds that finding and no other.
export function searchFindings(findings: readonly Finding[], query: string): Finding[] {
  if (isFindingId(query)) return findings.filter(f => f.id.toLowerCase() === query.trim().toLowerCase())
  return findings.filter(f => holdsEveryWord([f.id, f.severity, f.status, STATUS_WORDS[f.status], f.title, f.detail, f.location, f.closeNote].join('\n'), query))
}

// One search result as Claude reads it. `isFull` (a search by its id) adds
// the detail, the task it became and why it closed.
export function findingResultLine(f: Finding, isFull = false): string {
  const line = `- ${f.id} [${STATUS_WORDS[f.status]}; ${f.severity}; noted ${f.at.slice(0, 10)} by ${f.by === 'person' ? 'the person' : 'Claude'}] ${f.title}${f.location !== '' ? ` at ${f.location}` : ''}`
  if (!isFull) return line
  return [
    line,
    ...(f.detail !== '' ? [`  Detail: ${f.detail}`] : []),
    ...(f.taskId !== null ? [`  Task: #${f.taskId}`] : []),
    ...(f.closeNote !== '' ? [`  Closed ${f.closedAt.slice(0, 10)} by ${f.closedBy === 'person' ? 'the person' : f.closedBy === 'task' ? 'its task' : 'Claude'}: ${f.closeNote}`] : []),
  ].join('\n')
}
