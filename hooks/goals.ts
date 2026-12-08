// Pure rules of the goals and of the goal tag a task carries: no `$`.
import type { Goal, TaskRow } from '../types'

// The tag of a task that belongs to no goal.
export const NO_GOAL = 'no-goal'
// The key of the tasks that carry no tag, in countsByTag.
export const UNTAGGED = ''

// A tag opens the subject: `[g2] Build the gate`, `[no-goal] Deploy check`.
const TAG = /^\s*\[\s*([A-Za-z0-9_-]+)\s*\]\s*/

// How much of a goal's text a refusal quotes (the definition holds it in full).
const GOAL_WORDS_KEPT = 80

export type TagKind = 'goal' | 'no-goal' | 'unknown' | 'none'
export type Tag = { kind: TagKind; id: string; rest: string }

// The tag a subject opens with: a goal of the board, `no-goal`, brackets that
// name neither (`unknown`), or none.
export function readTag(subject: string, goals: readonly Goal[]): Tag {
  const found = TAG.exec(subject)
  if (!found) return { kind: 'none', id: '', rest: subject.trim() }
  const id = (found[1] as string).toLowerCase()
  const rest = subject.slice(found[0].length).trim()
  if (id === NO_GOAL) return { kind: 'no-goal', id, rest }
  const goal = goals.find(g => g.id.toLowerCase() === id)
  return goal ? { kind: 'goal', id: goal.id, rest } : { kind: 'unknown', id, rest }
}

const isTagged = (tag: Tag): boolean => tag.kind === 'goal' || tag.kind === 'no-goal'

// The active milestone: the first goal not done. With none, no task is held.
export const activeGoal = (goals: readonly Goal[]): Goal | undefined => goals.find(g => !g.isDone)

const shorten = (text: string, kept: number): string => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= kept ? line : `${line.slice(0, kept - 1).trimEnd()}…`
}

// The open goals as a refusal names them.
export function goalsLine(goals: readonly Goal[]): string {
  const active = activeGoal(goals)
  return goals
    .filter(g => !g.isDone)
    .map(g => `${g.id}${g.id === active?.id ? ' (the active milestone)' : ''}: ${shorten(g.text, GOAL_WORDS_KEPT)}`)
    .join('; ')
}

const howToTag = (goals: readonly Goal[], active: Goal): string =>
  `Start the subject with a goal's id in brackets, as in "[${active.id}] Build the gate". Open goals of this board: ${goalsLine(goals)}. Work that serves the active milestone goes under [${active.id}]. [${NO_GOAL}] is for work the person asked for that belongs to no goal, and for upkeep the session owes (a timed check, a deploy check, a review another session asked for). Something you noticed is no task: note it with mcp__project-board__note_finding. A goal the person named that is not on the board you add with mcp__project-board__add_goal. Pick the tag yourself; do not ask the person which one.`

const whyNoTag = (tag: Tag): string => (tag.kind === 'unknown' ? `[${tag.id}] is no goal of this board` : 'its subject names no goal')

// What the board answers Claude's TaskCreate while a goal is open; null lets it run.
export function createRefusal(goals: readonly Goal[], subject: string): string | null {
  const active = activeGoal(goals)
  if (!active) return null
  const tag = readTag(subject, goals)
  if (tag.kind === 'no-goal') return null
  if (tag.kind === 'goal') {
    if (goals.find(g => g.id === tag.id)?.isDone !== true) return null
    return `The project board did not add this task: goal ${tag.id} is done. ${howToTag(goals, active)}`
  }
  return `The project board did not add this task: ${whyNoTag(tag)}. ${howToTag(goals, active)}`
}

// What the board answers Claude's TaskUpdate while a goal is open; null lets it
// run. An open task keeps a tag through a rename, and a task starts only under
// the active milestone or [no-goal]. Marking a task completed always passes.
export function updateRefusal(
  goals: readonly Goal[],
  tasks: readonly TaskRow[],
  input: { taskId?: unknown; subject?: unknown; status?: unknown },
): string | null {
  const active = activeGoal(goals)
  if (!active) return null
  const id = typeof input.taskId === 'string' ? input.taskId : ''
  const held = tasks.find(t => t.id === id)
  const status = typeof input.status === 'string' ? input.status : held?.status
  const subject = typeof input.subject === 'string' ? input.subject : held?.subject
  // A task the board does not know is the engine's to answer.
  if (subject === undefined || status === 'completed' || status === 'deleted') return null
  const tag = readTag(subject, goals)
  if (typeof input.subject === 'string' && !isTagged(tag)) {
    return `The project board did not rename task #${id}: ${tag.kind === 'unknown' ? `[${tag.id}] is no goal of this board` : 'the new subject names no goal'}. ${howToTag(goals, active)}`
  }
  if (input.status !== 'in_progress' || held?.status === 'in_progress') return null
  if (tag.kind === 'no-goal' || (tag.kind === 'goal' && tag.id === active.id)) return null
  if (tag.kind === 'goal') {
    return `The project board did not start task #${id}: it is filed under ${tag.id}, and the active milestone is ${active.id} (${shorten(active.text, GOAL_WORDS_KEPT)}). Work on the tasks of ${active.id}. Only the person moves a milestone: they tick a goal or reorder the goals on the board's Project tab. If this task serves ${active.id}, change its tag (TaskUpdate, subject) and start it. If the person asked for this task now, tell them in one line that it is filed under ${tag.id} and that moving ${tag.id} to the top starts it.`
  }
  return `The project board did not start task #${id}: ${whyNoTag(tag)}. Give it its tag first (TaskUpdate, subject), then start it. ${howToTag(goals, active)}`
}

// The subject of a task the person makes in the pane while a goal is open: the
// one they typed when it carries a tag, else with the active milestone's tag
// (a task they add) or [no-goal] (a finding they make a task).
export function paneSubject(subject: string, goals: readonly Goal[], without: 'active' | 'no-goal'): string {
  const text = subject.trim()
  const active = activeGoal(goals)
  if (!active || isTagged(readTag(text, goals))) return text
  return `[${without === 'active' ? active.id : NO_GOAL}] ${text}`
}

export type GoalCount = { open: number; done: number }

// The tasks counted by what they are filed under: a goal's id, NO_GOAL or UNTAGGED.
export function countsByTag(tasks: readonly TaskRow[], goals: readonly Goal[]): Map<string, GoalCount> {
  const counts = new Map<string, GoalCount>()
  for (const task of tasks) {
    const tag = readTag(task.subject, goals)
    const key = tag.kind === 'goal' ? tag.id : tag.kind === 'no-goal' ? NO_GOAL : UNTAGGED
    const held = counts.get(key) ?? { open: 0, done: 0 }
    counts.set(key, task.status === 'completed' ? { ...held, done: held.done + 1 } : { ...held, open: held.open + 1 })
  }
  return counts
}

// The tasks filed under one goal, in the order given.
export function tasksOf(tasks: readonly TaskRow[], goals: readonly Goal[], goalId: string): TaskRow[] {
  return tasks.filter(t => {
    const tag = readTag(t.subject, goals)
    return tag.kind === 'goal' && tag.id === goalId
  })
}

// The line over the task list while a goal is open: where the open tasks are filed.
export function summaryLine(tasks: readonly TaskRow[], goals: readonly Goal[]): string {
  const active = activeGoal(goals)
  if (!active) return ''
  const counts = countsByTag(tasks, goals)
  const open = (key: string): number => counts.get(key)?.open ?? 0
  const other = goals.filter(g => g.id !== active.id).reduce((sum, g) => sum + open(g.id), 0)
  const parts = [`Active milestone ${active.id}: ${open(active.id)} open`]
  if (other > 0) parts.push(`other goals: ${other}`)
  if (open(NO_GOAL) > 0) parts.push(`no goal: ${open(NO_GOAL)}`)
  if (open(UNTAGGED) > 0) parts.push(`no tag: ${open(UNTAGGED)}`)
  return parts.join(' · ')
}

// What the definition says under the milestone rule while a goal is open.
export const GOAL_TAG_RULE =
  'Every task names its goal: its subject starts with the goal\'s id in brackets, as in "[g2] Build the gate". [no-goal] is for work the person asked for that belongs to no goal, and for upkeep the session owes (a timed check, a deploy check, a review another session asked for); work you noticed is a finding, not a task. The board refuses a new task without a tag, and it refuses to start a task that is not under the active milestone or [no-goal]. Pick the tag yourself; do not ask the person which one. A goal the person named that is not on this list you add with mcp__project-board__add_goal (load it with ToolSearch, select:mcp__project-board__add_goal, if you see only its name): it goes to the end of the list, and only the person ticks, moves, edits or deletes goals.'

// The open tasks from before the goals, which carry no tag yet; null with none.
export function untaggedLine(tasks: readonly TaskRow[], goals: readonly Goal[]): string | null {
  if (!activeGoal(goals)) return null
  const ids = tasks.filter(t => t.status !== 'completed' && !isTagged(readTag(t.subject, goals))).map(t => `#${t.id}`)
  if (ids.length === 0) return null
  return `${ids.length} open task${ids.length === 1 ? ' has' : 's have'} no goal tag (${ids.join(', ')}): give each its tag with TaskUpdate (subject) before you start it or rename it.`
}

// The add_goal tool's input, checked; a string says what is wrong.
export function goalInput(input: Record<string, unknown>): { text: string } | string {
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  return text === '' ? 'A goal needs words.' : { text }
}

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()

// The goal that says the same already, if one does.
export const sameGoal = (goals: readonly Goal[], text: string): Goal | undefined => goals.find(g => plain(g.text) === plain(text))

// What Claude is told after its add_goal put goal `id` at the end of `goals`.
export function addGoalResult(goals: readonly Goal[], id: string): string {
  const goal = goals.find(g => g.id === id)
  const active = activeGoal(goals)
  const lead = `Added goal ${id} at the end of the board's goals: ${goal?.text ?? ''}. The person sees it on the Project tab, marked as added by you, and can edit, move or delete it.`
  if (!active || active.id === id) return `${lead} It is the active milestone: no goal before it is open.`
  return `${lead} The active milestone stays ${active.id}: ${id} becomes active when the goals before it are done or the person moves it up. You may file tasks under [${id}] now; the board lets you start them once ${id} is the active milestone.`
}

export const ADD_GOAL_SPEC = {
  name: 'add_goal',
  title: 'Add a goal',
  whenToUse:
    "When the person names a goal or milestone of this session that is not on the board, or asks you to write the session's goals. Not for a step of a goal that is on the board (make a task), and not for something you noticed (note a finding).",
  searchHint: 'add goal milestone project board',
  description:
    "Adds a goal at the end of the goals on this session's project board. The person sees it on the Project tab, marked as added by Claude, and can edit, move or delete it. The first goal not done is the active milestone, so a goal you add becomes active only when the goals before it are done or the person moves it up. Only the person ticks, reorders, edits and deletes goals. Write the goal as an outcome, with how one sees that it is reached, in one or two sentences.",
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'The goal: the outcome, and how one sees that it is reached.' },
    },
    required: ['text'],
  },
} as const
