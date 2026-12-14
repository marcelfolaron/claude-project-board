// What the board CLI (cli/board) makes of a session's files, as pure
// functions: no `$` and no file system. The CLI reads the files and the
// engine's records of running sessions; these functions decide what they say.
import type { BoardFile, Decision, Finding, MessageEntry, TaskRow } from '../types'
import { isBoardEmpty, orderedTasks, parseBoard } from './board'
import { isClosed } from './findings'
import { goalRole, primaryGoal, readTag, secondaryGoal } from './goals'
import { waitingOn } from './messages'

// A board file as read: a board, no file, a file that is not JSON (as when a
// write was cut off), or JSON that is not a board this version reads.
export type BoardRead =
  | { state: 'ok'; board: BoardFile }
  | { state: 'none' }
  | { state: 'unreadable'; reason: string }
  | { state: 'unsupported'; reason: string }

export function readBoard(text: string | null, sessionId: string): BoardRead {
  if (text === null) return { state: 'none' }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    // The board writes its file in place, so a read can meet half a file: run again.
    return { state: 'unreadable', reason: `not JSON (it may have been caught mid-write; run again): ${error instanceof Error ? error.message : String(error)}` }
  }
  const board = parseBoard(text, sessionId)
  if (board !== null) return { state: 'ok', board }
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const reason =
    r.version !== 1 && r.version !== 2
      ? `board version ${JSON.stringify(r.version)}; this version reads 1 and 2`
      : r.sessionId !== sessionId
        ? `the session id inside is ${JSON.stringify(r.sessionId)}, not the file's`
        : 'a field this version does not read'
  return { state: 'unsupported', reason }
}

// The engine's record of one running Claude Code process
// (`<config dir>/sessions/<pid>.json`). Not a documented interface: a record
// without these fields is skipped, and the session then shows as not running.
export type SessionRecord = {
  pid: number
  sessionId: string
  cwd: string
  name: string
  status: string
  kind: string
  claudeVersion: string
  updatedAt: string
  configDir: string
}

export function readSessionRecord(text: string, configDir: string): SessionRecord | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.pid !== 'number' || typeof r.sessionId !== 'string' || r.sessionId === '') return null
  const str = (value: unknown): string => (typeof value === 'string' ? value : '')
  return {
    pid: r.pid,
    sessionId: r.sessionId,
    cwd: str(r.cwd),
    name: str(r.name),
    status: str(r.status),
    kind: str(r.kind),
    claudeVersion: str(r.version),
    updatedAt: typeof r.updatedAt === 'number' ? new Date(r.updatedAt).toISOString() : '',
    configDir,
  }
}

// The account a config folder is: `default` for ~/.claude, else the folder's name.
export const accountOf = (configDir: string, home: string): string =>
  configDir.replace(/\/+$/, '') === `${home}/.claude` ? 'default' : (configDir.replace(/\/+$/, '').split('/').pop() ?? configDir)

// One session the CLI can name: its id, the names it goes by (the board's
// name, the engine's session title) and whether a process runs it now.
export type Candidate = { sessionId: string; names: readonly string[]; isRunning: boolean }

export type Resolved = { sessionId: string } | { error: string; candidates: string[] }

const label = (c: Candidate): string => `${c.sessionId}${c.names[0] ? ` (${c.names[0]})` : ''}${c.isRunning ? ' running' : ''}`

// Finds the one session a query names: its full id, a unique id prefix of 4 or
// more characters, or a name (case ignored; a running session's name before an
// old board's). A query that fits more than one session is an error that lists
// them: the CLI never picks one, as a later change would go to the wrong board.
export function resolveSession(candidates: readonly Candidate[], query: string): Resolved {
  const q = query.trim()
  if (q === '') return { error: 'Name a session: its id, an id prefix or its name.', candidates: [] }
  const exact = candidates.filter(c => c.sessionId === q)
  if (exact.length > 0) return { sessionId: q }
  const pick = (found: readonly Candidate[], how: string): Resolved | null => {
    if (found.length === 1) return { sessionId: found[0]!.sessionId }
    if (found.length > 1) return { error: `"${q}" ${how} ${found.length} sessions; name one by its id.`, candidates: found.map(label) }
    return null
  }
  if (/^[0-9a-f-]{4,}$/i.test(q)) {
    const byPrefix = pick(candidates.filter(c => c.sessionId.startsWith(q.toLowerCase())), 'starts the id of')
    if (byPrefix !== null) return byPrefix
  }
  const named = candidates.filter(c => c.names.some(n => n.trim().toLowerCase() === q.toLowerCase()))
  const running = pick(named.filter(c => c.isRunning), 'is the name of')
  if (running !== null) return running
  return pick(named, 'is the name of') ?? { error: `No session is named or starts with "${q}".`, candidates: [] }
}

// A task as the CLI gives it: the row, its goal tag and the goal's role now.
export type TaskView = TaskRow & { owner: string; goal: string; role: 'primary' | 'secondary' | 'no-goal' | 'other' | 'untagged'; changedAt: string }

export function taskView(row: TaskRow, owner: string, changedAt: string, board: BoardFile | null): TaskView {
  const goals = board?.goals ?? []
  const tag = readTag(row.subject, goals)
  const role =
    tag.kind === 'goal' ? goalRole(goals, tag.id) || 'other' : tag.kind === 'no-goal' ? 'no-goal' : tag.kind === 'unknown' ? 'other' : 'untagged'
  return { ...row, owner, goal: tag.kind === 'goal' || tag.kind === 'unknown' ? tag.id : '', role, changedAt }
}

// The tasks in the board's order (the person's order first, then by id).
export const inBoardOrder = (tasks: readonly TaskView[], board: BoardFile | null): TaskView[] =>
  orderedTasks(tasks, board?.order ?? []) as TaskView[]

export function summary(board: BoardFile | null, tasks: readonly TaskView[]) {
  const goals = board?.goals ?? []
  const brief = (g: { id: string; text: string } | undefined) => (g === undefined ? null : { id: g.id, text: g.text })
  return {
    primaryGoal: brief(primaryGoal(goals)),
    secondaryGoal: brief(secondaryGoal(goals)),
    goalsOpen: goals.filter(g => !g.isDone).length,
    taskCounts: {
      inProgress: tasks.filter(t => t.status === 'in_progress').length,
      pending: tasks.filter(t => t.status === 'pending').length,
      completed: tasks.filter(t => t.status === 'completed').length,
    },
  }
}

// What waits on someone: questions to the person still open, decisions Claude
// recorded that the person has not confirmed, messages to other sessions with
// no answer yet, and bugs not yet closed.
export function blockers(board: BoardFile | null) {
  if (board === null) return { openQuestions: [], toConfirm: [], waitingOn: [], findings: [] }
  const question = (d: Decision) => ({ id: d.id, question: d.question, options: d.options.map(o => o.label), recommendation: d.recommendation, at: d.at })
  const message = (m: MessageEntry) => ({ id: m.id, peer: m.peer, text: m.text, at: m.at })
  const finding = (f: Finding) => ({ id: f.id, title: f.title, severity: f.severity, status: f.status, taskId: f.taskId, at: f.at })
  return {
    openQuestions: board.decisions.filter(d => d.status === 'open' && d.movedTo === '').map(question),
    toConfirm: board.decisions.filter(d => d.status === 'decided' && d.by === 'claude' && !d.isConfirmed && d.movedTo === '').map(question),
    waitingOn: waitingOn(board.messages).map(message),
    findings: board.findings.filter(f => !isClosed(f)).map(finding),
  }
}

export const hasBlockers = (b: ReturnType<typeof blockers>): boolean =>
  b.openQuestions.length + b.toConfirm.length + b.waitingOn.length + b.findings.length > 0

const after = (at: string, since: number): boolean => at !== '' && Date.parse(at) > since

// What changed on one board after `since` (ms), from the times the board and
// the task files carry. Goals carry no time: when the board changed, the goals
// are given as they are now. `misses` says what this cannot see.
export function changesSince(board: BoardFile | null, tasks: readonly TaskView[], since: number) {
  const changedTasks = tasks.filter(t => after(t.changedAt, since))
  if (board === null) return { boardChangedAt: null, goals: null, tasks: changedTasks, decisions: [], findings: [], messages: [] }
  const boardChanged = after(board.updatedAt, since)
  return {
    boardChangedAt: boardChanged ? board.updatedAt : null,
    goals: boardChanged ? board.goals : null,
    tasks: changedTasks,
    decisions: board.decisions.filter(d => after(d.at, since) || after(d.decidedAt, since)).map(d => ({ id: d.id, question: d.question, status: d.status, answer: d.answer, by: d.by, at: d.at, decidedAt: d.decidedAt })),
    findings: board.findings.filter(f => after(f.at, since) || after(f.closedAt, since)).map(f => ({ id: f.id, title: f.title, status: f.status, closeNote: f.closeNote, at: f.at, closedAt: f.closedAt })),
    messages: board.messages.filter(m => after(m.at, since)).map(m => ({ id: m.id, dir: m.dir, peer: m.peer, text: m.text, at: m.at })),
  }
}

export const CHANGES_MISS =
  'Not seen: a task deleted since (its file is gone); which goal changed (goals carry no time, so a changed board gives its goals as they are now); PR status changes. The board time also moves on changes the board makes itself, such as the idle nudge.'

export const isWorthListing = (board: BoardFile): boolean =>
  !isBoardEmpty(board) || board.decisions.length > 0 || board.findings.length > 0 || board.messages.length > 0

// A time the CLI takes: an ISO time, or an age such as 30m, 2h or 1d.
export function parseSince(text: string, now: number): number | null {
  const age = /^(\d+)\s*([mhd])$/.exec(text.trim())
  if (age !== null) return now - Number(age[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[age[2] as 'm' | 'h' | 'd']
  const at = Date.parse(text)
  return Number.isNaN(at) ? null : at
}
