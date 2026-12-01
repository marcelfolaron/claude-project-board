// Pure rules of the project decision log: one log per repository, shared by
// every session and worktree of it through the plugin's store. Only decisions
// the person confirmed are in it; the ones they pin go to Claude everywhere.
import type { Decision, ProjectDecision } from '../types'

// The form of the store entry this version writes. A copy that finds a later
// one reads nothing and writes nothing: an older board in another session must
// not drop what it does not know.
export const PROJECT_FORMAT = 1

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const str = (value: unknown): string => (typeof value === 'string' ? value : '')

function parseEntry(e: Record<string, unknown>): ProjectDecision | null {
  if (typeof e.id !== 'string' || e.id === '') return null
  return {
    id: e.id,
    question: str(e.question),
    options: Array.isArray(e.options) ? e.options.filter(isRecord).map(o => ({ label: str(o.label), effect: str(o.effect) })) : [],
    recommendation: str(e.recommendation),
    answer: str(e.answer),
    words: str(e.words),
    by: e.by === 'claude' || e.by === 'person' ? e.by : 'question',
    status: e.status === 'withdrawn' ? 'withdrawn' : 'decided',
    isPinned: e.isPinned === true,
    fromSession: str(e.fromSession),
    sourceId: str(e.sourceId),
    at: str(e.at),
    decidedAt: str(e.decidedAt),
  }
}

// The store entry as this version reads it: its decisions, 'newer' when a later
// board wrote it, or an empty log when nothing is stored yet.
export function parseProjectLog(raw: unknown): ProjectDecision[] | 'newer' {
  if (raw === undefined || raw === null) return []
  if (!isRecord(raw)) return []
  if (typeof raw.format === 'number' && raw.format > PROJECT_FORMAT) return 'newer'
  return Array.isArray(raw.decisions) ? raw.decisions.filter(isRecord).map(parseEntry).filter((d): d is ProjectDecision => d !== null) : []
}

// A versioned store read as Claude Code 2.1.333 and later answer it; null for
// 2.1.332's answer to the same call, the bare value, which carries no version.
export function asVersionedRead(held: unknown): { value: unknown; version: number } | null {
  if (!isRecord(held) || typeof held.version !== 'number' || !('value' in held)) return null
  return { value: held.value, version: held.version }
}

// What goes back to the store: the entry as it was read, with this version's
// form, the repository's name and the decisions.
export function projectEntry(raw: unknown, repo: string, decisions: readonly ProjectDecision[]): Record<string, unknown> {
  return { ...(isRecord(raw) ? raw : {}), format: PROJECT_FORMAT, repo, decisions }
}

export function newProjectId(decisions: readonly ProjectDecision[]): string {
  const used = decisions.map(d => Number(/^p(\d+)$/.exec(d.id)?.[1] ?? 0))
  return `p${Math.max(0, ...used) + 1}`
}

// A confirmed session decision as a project decision.
export function fromSessionDecision(d: Decision, id: string, fromSession: string): ProjectDecision {
  return {
    id,
    question: d.question,
    options: d.options,
    recommendation: d.recommendation,
    answer: d.answer,
    words: d.words,
    by: d.by,
    status: 'decided',
    isPinned: false,
    fromSession,
    sourceId: d.sourceId,
    at: d.at,
    decidedAt: d.decidedAt,
  }
}

// The repository's name from its git common folder (`…/name/.git`), else the
// folder's own name.
export function repoName(key: string): string {
  const parts = key.replace(/\/+$/, '').split('/')
  const last = parts.at(-1) ?? key
  return last === '.git' ? (parts.at(-2) ?? last) : last.replace(/\.git$/, '')
}

// One pinned decision as Claude is told it.
export const pinLine = (d: ProjectDecision): string =>
  `${d.id} (${d.decidedAt.slice(0, 10)}): ${d.question !== '' ? `${d.question} → ${d.answer}` : d.answer}${d.words !== '' && d.words !== d.answer ? `. Their words: ${JSON.stringify(d.words)}` : ''}`

export type PinRow = { id: string; line: string }

// The pinned decisions that stand, as the rows Claude is told.
export const pinRows = (decisions: readonly ProjectDecision[]): PinRow[] =>
  decisions.filter(d => d.isPinned && d.status === 'decided').map(d => ({ id: d.id, line: pinLine(d) }))

export function parsePinsTold(text: string): PinRow[] {
  if (text === '') return []
  try {
    const rows = JSON.parse(text) as unknown
    return Array.isArray(rows) ? rows.filter(isRecord).map(r => ({ id: str(r.id), line: str(r.line) })) : []
  } catch {
    return []
  }
}

// What changed in the pins since Claude was told them, as one note; null when
// nothing did.
export function pinChangeText(repo: string, told: readonly PinRow[], now: readonly PinRow[]): string | null {
  const was = new Map(told.map(r => [r.id, r.line]))
  const is = new Map(now.map(r => [r.id, r.line]))
  const added = now.filter(r => !was.has(r.id))
  const changed = now.filter(r => was.has(r.id) && was.get(r.id) !== r.line)
  const removed = told.filter(r => !is.has(r.id))
  if (added.length + changed.length + removed.length === 0) return null
  return [
    `The person's pinned project decisions for ${repo} changed (shared by every session of the project; follow them, and ask before going against one):`,
    ...added.map(r => `- pinned ${r.line}`),
    ...changed.map(r => `- changed ${r.line}`),
    ...removed.map(r => `- no longer pinned or withdrawn: ${r.id} (${was.get(r.id) ?? ''})`),
  ].join('\n')
}
