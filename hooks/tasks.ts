// Pure reading of the engine's task files: no `$`.
import type { TaskRow, TaskStatus } from '../types'

const STATUSES: readonly string[] = ['pending', 'in_progress', 'completed']

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])

// One task file's text as a row, or null for a file that is not a live task
// (unreadable, deleted, or a status this build does not know).
export function parseTaskFile(text: string): TaskRow | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const t = raw as Record<string, unknown>
  if (typeof t.id !== 'string' || typeof t.subject !== 'string') return null
  if (typeof t.status !== 'string' || !STATUSES.includes(t.status)) return null
  return {
    id: t.id,
    subject: t.subject,
    description: typeof t.description === 'string' ? t.description : '',
    activeForm: typeof t.activeForm === 'string' ? t.activeForm : '',
    status: t.status as TaskStatus,
    blocks: strings(t.blocks),
    blockedBy: strings(t.blockedBy),
  }
}

// The engine names each task file `<id>.json`; the folder also holds a lock.
export const isTaskFileName = (name: string): boolean => /^[^.][^/]*\.json$/.test(name)

// What changes when any task file changes: names, sizes and times.
export function folderSignature(entries: readonly { name: string; size: number; mtimeMs: number }[]): string {
  return entries
    .filter(e => isTaskFileName(e.name))
    .map(e => `${e.name}:${e.size}:${e.mtimeMs}`)
    .sort()
    .join('|')
}

export const sameRows = (a: readonly TaskRow[], b: readonly TaskRow[]): boolean => JSON.stringify(a) === JSON.stringify(b)

export const STATUS_GLYPH: Record<TaskStatus, string> = {
  in_progress: '■',
  pending: '□',
  completed: '✓',
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  in_progress: 'In progress',
  pending: 'Pending',
  completed: 'Done',
}

// The model's TaskUpdate to `deleted` (decision d13: only the person deletes
// tasks). `origin` is `next.origin.plugin`: "engine" for the model's call, in
// the main loop or a subagent; a plugin's own `$.tool.call` (the pane's
// delete) carries that plugin's name (Claude Code 2.1.332, measured).
export const isClaudeDelete = (e: unknown, origin: string): boolean => origin === 'engine' && (e as { status?: unknown }).status === 'deleted'
