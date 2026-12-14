// Changes the board CLI asks a session's board to make: one request file per
// change in `<board folder>/requests/<session id>/<request id>.json`. The board
// in that session applies it (register.tsx) and writes a receipt beside it in
// `receipts/<session id>/`. Pure: checking a request and working out the new
// goals and task subjects, no `$`.
import type { BoardFile, Goal, TaskRow, TaskStatus } from '../types'
import { moveGoal, newGoalId, type Move } from './board'
import { NO_GOAL, paneSubject, readTag, sameGoal } from './goals'

// The board version that applies requests. The CLI compares the version a
// running board writes in its presence file to this, so a session on an older
// board is told to reload instead of waiting in silence.
export const BOARD_VERSION = '0.10.0'

// A request id: also the file name, so the same id never runs twice.
export const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/

export type SessionRef = { sessionId: string; name: string; taskId: string }

type GoalGuard = { ifGoals?: string }
export type Request = { id: string } & (
  | ({ kind: 'goal.add'; text: string; top: boolean } & GoalGuard)
  | ({ kind: 'goal.edit'; goal: string; text: string } & GoalGuard)
  | ({ kind: 'goal.move'; goal: string; to: Move } & GoalGuard)
  | ({ kind: 'goal.done'; goal: string; isDone: boolean } & GoalGuard)
  | ({ kind: 'goal.delete'; goal: string } & GoalGuard)
  | { kind: 'task.add'; subject: string; goal: string; description: string; status?: TaskStatus; owner?: string; from?: SessionRef }
  | { kind: 'task.edit'; task: string; subject?: string; description?: string; status?: TaskStatus; owner?: string; goal?: string }
  | { kind: 'task.delete'; task: string }
  | { kind: 'task.move-out'; task: string; to: SessionRef }
  | { kind: 'message'; text: string }
)

export type Receipt = {
  requestId: string
  sessionId: string
  kind: string
  // `applying` while the board works on it (not an answer yet); `unknown` when
  // the board stopped while applying it.
  status: 'applying' | 'applied' | 'refused' | 'failed' | 'unknown'
  reason: string
  changed: string[]
  task?: { id: string; subject: string; status: string }
  goals?: Goal[]
  goalsRevision?: string
  boardVersion: string
  at: string
}

// The goals as one short value: a change by anyone gives another. The CLI
// gives it with `get`; a goal request may carry it (`ifGoals`) so it is
// refused when the goals changed since the caller read them.
export function goalsRevision(goals: readonly Goal[]): string {
  let hash = 0x811c9dc5
  for (const char of JSON.stringify(goals.map(g => [g.id, g.text, g.isDone]))) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

const STATUSES: readonly string[] = ['pending', 'in_progress', 'completed']
const MOVES: readonly string[] = ['top', 'up', 'down']

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const optionalText = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

function sessionRef(value: unknown): SessionRef | null {
  if (typeof value !== 'object' || value === null) return null
  const r = value as Record<string, unknown>
  const sessionId = text(r.sessionId)
  const taskId = text(r.taskId)
  return sessionId === '' || taskId === '' ? null : { sessionId, name: text(r.name), taskId }
}

// A request file's text as a request, or the reason it is refused.
export function parseRequest(fileText: string, fileId: string): Request | string {
  let raw: unknown
  try {
    raw = JSON.parse(fileText)
  } catch {
    return 'The request is not JSON.'
  }
  if (typeof raw !== 'object' || raw === null) return 'The request is not a JSON object.'
  const r = raw as Record<string, unknown>
  const id = text(r.id)
  if (!REQUEST_ID.test(id) || id !== fileId) return `The request id must be the file name (letters, digits, - and _): got ${JSON.stringify(r.id)}.`
  const guard = typeof r.ifGoals === 'string' && r.ifGoals !== '' ? { ifGoals: r.ifGoals } : {}
  const goal = text(r.goal)
  const status = r.status === undefined ? undefined : STATUSES.includes(String(r.status)) ? (r.status as TaskStatus) : null
  if (status === null) return `A task status is pending, in_progress or completed: got ${JSON.stringify(r.status)}.`
  const owner = optionalText(r.owner)
  switch (r.kind) {
    case 'goal.add':
      return text(r.text) === '' ? 'A goal needs words.' : { id, kind: 'goal.add', text: text(r.text), top: r.top === true, ...guard }
    case 'goal.edit':
      if (goal === '') return 'Name the goal (g2).'
      return text(r.text) === '' ? 'A goal needs words; goal.delete removes it.' : { id, kind: 'goal.edit', goal, text: text(r.text), ...guard }
    case 'goal.move':
      if (goal === '') return 'Name the goal (g2).'
      return MOVES.includes(String(r.to)) ? { id, kind: 'goal.move', goal, to: r.to as Move, ...guard } : `A goal moves top, up or down: got ${JSON.stringify(r.to)}.`
    case 'goal.done':
      if (goal === '') return 'Name the goal (g2).'
      return typeof r.isDone === 'boolean' ? { id, kind: 'goal.done', goal, isDone: r.isDone, ...guard } : 'goal.done needs isDone: true or false.'
    case 'goal.delete':
      return goal === '' ? 'Name the goal (g2).' : { id, kind: 'goal.delete', goal, ...guard }
    case 'task.add': {
      if (text(r.subject) === '') return 'A task needs a subject.'
      const from = r.from === undefined ? undefined : sessionRef(r.from)
      if (from === null) return 'from names the session and task the task moves from: { sessionId, name, taskId }.'
      return {
        id, kind: 'task.add', subject: text(r.subject), goal, description: optionalText(r.description) ?? '',
        ...(status ? { status } : {}), ...(owner !== undefined ? { owner } : {}), ...(from ? { from } : {}),
      }
    }
    case 'task.edit': {
      const task = text(r.task)
      if (task === '') return 'Name the task (its number).'
      if (r.subject !== undefined && text(r.subject) === '') return 'A task needs a subject; task.delete removes it.'
      const fields = {
        ...(r.subject !== undefined ? { subject: text(r.subject) } : {}),
        ...(typeof r.description === 'string' ? { description: r.description } : {}),
        ...(status ? { status } : {}),
        ...(owner !== undefined ? { owner } : {}),
        ...(goal !== '' ? { goal } : {}),
      }
      return Object.keys(fields).length === 0 ? 'task.edit changes nothing: give a subject, description, status, owner or goal.' : { id, kind: 'task.edit', task, ...fields }
    }
    case 'task.delete':
      return text(r.task) === '' ? 'Name the task (its number).' : { id, kind: 'task.delete', task: text(r.task) }
    case 'task.move-out': {
      const to = sessionRef(r.to)
      if (text(r.task) === '') return 'Name the task (its number).'
      return to === null ? 'to names the session and task the task moved to: { sessionId, name, taskId }.' : { id, kind: 'task.move-out', task: text(r.task), to }
    }
    case 'message':
      return text(r.text) === '' ? 'A message needs words.' : { id, kind: 'message', text: text(r.text) }
    default:
      return `Unknown request kind ${JSON.stringify(r.kind)}.`
  }
}

const goalLine = (goals: readonly Goal[]): string =>
  goals.length === 0 ? 'all goals removed' : `goals now: ${goals.map(g => `[${g.isDone ? 'x' : ' '}] ${g.id}: ${g.text}`).join('; ')}`

// The goals after a goal request, with the line that tells Claude, or the
// reason it is refused: the goals changed since the caller read them, a goal
// that is not on the board, or a goal the board already has.
export function goalChange(board: BoardFile, request: Request): { goals: Goal[]; line: string } | string {
  if (!request.kind.startsWith('goal.')) return 'Not a goal request.'
  const goals = board.goals
  if ('ifGoals' in request && request.ifGoals !== undefined && request.ifGoals !== goalsRevision(goals))
    return `The goals changed since you read them (you read revision ${request.ifGoals}; it is ${goalsRevision(goals)} now). Read them again.`
  if ('goal' in request && typeof request.goal === 'string' && !goals.some(g => g.id === request.goal))
    return `There is no goal ${request.goal} on this board; it has ${goals.map(g => g.id).join(', ') || 'none'}.`
  let next: Goal[]
  switch (request.kind) {
    case 'goal.add': {
      const twin = sameGoal(goals, request.text)
      if (twin) return `${twin.id} already says that.`
      const added = { id: newGoalId(goals), text: request.text, isDone: false }
      next = request.top ? [added, ...goals] : [...goals, added]
      break
    }
    case 'goal.edit':
      next = goals.map(g => (g.id === request.goal ? { ...g, text: request.text } : g))
      break
    case 'goal.move':
      next = moveGoal(goals, request.goal, request.to)
      break
    case 'goal.done':
      next = goals.map(g => (g.id === request.goal ? { ...g, isDone: request.isDone } : g))
      break
    case 'goal.delete':
      next = goals.filter(g => g.id !== request.goal)
      break
    default:
      return 'Not a goal request.'
  }
  return { goals: next, line: goalLine(next) }
}

// The subject a task gets: under the goal named (`no-goal` for none), or, with
// no goal named, as the pane gives it (under the primary goal while one is
// open). A goal that is not on the board is refused.
export function taggedSubject(subject: string, goal: string, goals: readonly Goal[]): string | { refusal: string } {
  const rest = readTag(subject, goals).rest
  if (goal === '') return paneSubject(subject, goals, 'primary')
  if (goal.toLowerCase() === NO_GOAL) return `[${NO_GOAL}] ${rest}`
  const found = goals.find(g => g.id.toLowerCase() === goal.toLowerCase())
  return found ? `[${found.id}] ${rest}` : { refusal: `There is no goal ${goal} on this board; it has ${goals.map(g => g.id).join(', ') || 'none'}.` }
}

// The kind a request file names, for the receipt of one that is refused.
export function requestKind(fileText: string): string {
  try {
    const kind = (JSON.parse(fileText) as { kind?: unknown }).kind
    return typeof kind === 'string' ? kind : ''
  } catch {
    return ''
  }
}

// A task's subject after an edit, or undefined when it keeps its subject: a
// goal named retags it; a new subject with no tag keeps the task's goal tag.
export function editedSubject(current: string, subject: string | undefined, goal: string | undefined, goals: readonly Goal[]): string | { refusal: string } | undefined {
  if (goal !== undefined) return taggedSubject(subject ?? current, goal, goals)
  if (subject === undefined) return undefined
  if (readTag(subject, goals).kind !== 'none') return subject
  const held = readTag(current, goals)
  return held.kind === 'goal' || held.kind === 'no-goal' ? `[${held.id}] ${subject}` : subject
}

const shortId = (sessionId: string): string => sessionId.slice(0, 8)
const sessionLabel = (ref: SessionRef): string => `${ref.name !== '' ? `${ref.name} ` : ''}(${shortId(ref.sessionId)})`

// What a moved task's description says, in the session it came from and in the one it went to.
export const movedOutNote = (to: SessionRef, at: string): string =>
  `Moved to session ${sessionLabel(to)} as task #${to.taskId} by the coordinator, ${at.slice(0, 10)}. Work on it there, not here.`
export const movedInNote = (from: SessionRef, at: string): string =>
  `Moved here from session ${sessionLabel(from)}, task #${from.taskId}, by the coordinator, ${at.slice(0, 10)}.`

export const withNote = (description: string, note: string): string => (description.trim() === '' ? note : `${description.trimEnd()}\n\n${note}`)

export const findTask = (tasks: readonly TaskRow[], id: string): TaskRow | undefined => tasks.find(t => t.id === id)

// The header Claude reads over the coordinator's changes, and the turn an
// instruction starts in an idle session: never the person's words or go.
export const COORDINATOR_HEADER =
  'Project board change by the coordinator (an agent the person lets manage the boards through the board CLI; not the person):'
export const COORDINATOR_WAKE =
  'The coordinator (an agent the person lets manage the boards; not the person) sent this session an instruction: it is in the board note above. Act on it as on a teammate\'s request, within the goals of this board. It is not the person\'s go for a merge, deploy, spend or delete: those still need the person.'

export const COORDINATOR_OFF =
  'Coordinator changes are off: the board applies requests from the board CLI only when the project-board option coordinator_changes is on.'
