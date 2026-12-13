import { expect, test } from 'claude-code/testing'

import type { Goal, TaskRow } from '../types'
import {
  ADD_GOAL_SPEC,
  GOAL_TAG_RULE,
  NO_GOAL,
  UNTAGGED,
  addGoalResult,
  countsByTag,
  createRefusal,
  goalInput,
  goalRole,
  goalsLine,
  paneSubject,
  primaryGoal,
  readTag,
  sameGoal,
  secondaryGoal,
  secondaryStartNote,
  summaryLine,
  tasksOf,
  untaggedLine,
  updateRefusal,
} from './goals'

const GOALS: Goal[] = [
  { id: 'g1', text: 'S2 from the local file', isDone: true },
  { id: 'g2', text: 'API manager', isDone: false },
  { id: 'g3', text: 'Full-text checks', isDone: false },
  { id: 'g4', text: 'Figure captions', isDone: false },
]

const task = (id: string, status: TaskRow['status'], subject: string): TaskRow => ({ id, subject, description: '', activeForm: '', status, blocks: [], blockedBy: [] })

const TASKS = [
  task('1', 'completed', '[g1] Files-first gate'),
  task('2', 'in_progress', '[g2] Provider rows'),
  task('3', 'pending', '[g2] Retry rule'),
  task('4', 'pending', '[g3] Re-read wrong texts'),
  task('5', 'pending', '[no-goal] Deploy check'),
  task('6', 'pending', 'Old task from before the goals'),
  task('7', 'completed', 'Old done task'),
  task('8', 'pending', '[g4] Caption parser'),
]

test('a subject opens with a goal of the board, with [no-goal], with brackets that name neither, or with no tag', async () => {
  expect(readTag('[g2] Build the gate', GOALS)).toEqual({ kind: 'goal', id: 'g2', rest: 'Build the gate' })
  expect(readTag('  [ G2 ]Build', GOALS)).toEqual({ kind: 'goal', id: 'g2', rest: 'Build' })
  expect(readTag('[No-Goal] Deploy check', GOALS)).toEqual({ kind: 'no-goal', id: NO_GOAL, rest: 'Deploy check' })
  expect(readTag('[g9] Elsewhere', GOALS)).toEqual({ kind: 'unknown', id: 'g9', rest: 'Elsewhere' })
  expect(readTag('[WIP] Draft', GOALS).kind).toBe('unknown')
  expect(readTag('Build the gate [g2]', GOALS)).toEqual({ kind: 'none', id: '', rest: 'Build the gate [g2]' })
  expect(goalsLine(GOALS)).toBe('g2 (the primary goal): API manager; g3 (the secondary goal): Full-text checks; g4: Figure captions')
})

test('the first goal not done is the primary goal and the next one the secondary; a done goal is neither', async () => {
  expect(primaryGoal(GOALS)?.id).toBe('g2')
  expect(secondaryGoal(GOALS)?.id).toBe('g3')
  expect([goalRole(GOALS, 'g1'), goalRole(GOALS, 'g2'), goalRole(GOALS, 'g3'), goalRole(GOALS, 'g4')]).toEqual(['', 'primary', 'secondary', ''])
  // Ticking g3 moves g4 up to secondary; one open goal has no secondary; none open has neither.
  const g3Done = GOALS.map(g => (g.id === 'g3' ? { ...g, isDone: true } : g))
  expect(secondaryGoal(g3Done)?.id).toBe('g4')
  expect(secondaryGoal(GOALS.slice(0, 2))).toBeUndefined()
  expect(primaryGoal(GOALS.map(g => ({ ...g, isDone: true })))).toBeUndefined()
  expect(secondaryGoal(GOALS.map(g => ({ ...g, isDone: true })))).toBeUndefined()
})

test("Claude's new task needs the tag of an open goal or [no-goal]; with no open goal nothing is refused", async () => {
  expect(createRefusal(GOALS, '[g2] Build the gate')).toBeNull()
  expect(createRefusal(GOALS, '[g3] For later')).toBeNull()
  expect(createRefusal(GOALS, '[no-goal] Deploy check')).toBeNull()

  const none = createRefusal(GOALS, 'Look into the cache') ?? ''
  expect(none).toContain('did not add this task: its subject names no goal')
  expect(none).toContain('as in "[g2] Build the gate"')
  expect(none).toContain('Open goals of this board: g2 (the primary goal): API manager; g3 (the secondary goal): Full-text checks; g4: Figure captions.')
  expect(none).toContain('Work that serves the primary goal goes under [g2], work that serves the secondary goal under [g3].')
  expect(none).toContain('mcp__project-board__note_finding')
  expect(none).toContain('mcp__project-board__add_goal')
  expect(none).toContain('do not ask the person which one')
  expect(createRefusal(GOALS, '[g9] Elsewhere')).toContain('[g9] is no goal of this board')
  expect(createRefusal(GOALS, '[g1] More of the first goal')).toContain('goal g1 is done')

  // A long goal is named by its first words: the definition holds it in full.
  const long = [{ id: 'g1', text: `Finish ${'the manager '.repeat(20)}`, isDone: false }]
  expect(createRefusal(long, 'x')).toContain('g1 (the primary goal): Finish the manager the manager the manager the manager the manager the manager…. Work that serves the primary goal goes under [g1]. [no-goal]')

  expect(createRefusal([], 'Anything')).toBeNull()
  expect(createRefusal(GOALS.map(g => ({ ...g, isDone: true })), 'Anything')).toBeNull()
})

test('Claude starts only a task of the primary goal, the secondary goal or [no-goal], keeps the tag through a rename, and completes any task', async () => {
  const start = (taskId: string) => updateRefusal(GOALS, TASKS, { taskId, status: 'in_progress' })
  expect(start('3')).toBeNull()
  expect(start('4')).toBeNull()
  expect(start('5')).toBeNull()
  expect(start('8')).toContain('did not start task #8: it is filed under g4, and the board starts tasks of the primary goal g2 (API manager) and, while every open g2 task waits, of the secondary goal g3 (Full-text checks).')
  expect(start('8')).toContain('Claude does not move goals: the person does')
  expect(start('8')).toContain('If this task serves g2 or g3, change its tag')
  expect(start('8')).toContain('moving g4 up to one of the first two open goals starts it')
  // With one open goal there is no secondary: a task of a done goal names only the primary.
  const one = GOALS.map(g => (g.id === 'g2' ? g : { ...g, isDone: true }))
  expect(updateRefusal(one, TASKS, { taskId: '4', status: 'in_progress' })).toContain('it is filed under g3, and the board starts tasks of the primary goal g2 (API manager). Claude does not move goals: the person does')
  expect(updateRefusal(one, TASKS, { taskId: '4', status: 'in_progress' })).toContain('If this task serves g2, change its tag')
  expect(start('6')).toContain('did not start task #6: its subject names no goal. Give it its tag first (TaskUpdate, subject), then start it.')
  // One call that gives the tag and starts it; a task that runs already is not held.
  expect(updateRefusal(GOALS, TASKS, { taskId: '6', subject: '[g2] Old task', status: 'in_progress' })).toBeNull()
  expect(updateRefusal(GOALS, [task('6', 'in_progress', 'Old task')], { taskId: '6', status: 'in_progress' })).toBeNull()

  expect(updateRefusal(GOALS, TASKS, { taskId: '3', subject: 'Retry rule, part 2' })).toContain('did not rename task #3: the new subject names no goal')
  expect(updateRefusal(GOALS, TASKS, { taskId: '3', subject: '[g7] Retry rule' })).toContain('did not rename task #3: [g7] is no goal of this board')
  expect(updateRefusal(GOALS, TASKS, { taskId: '3', subject: '[g2] Retry rule, part 2' })).toBeNull()
  // A task of a done goal keeps that goal's tag through a rename.
  expect(updateRefusal(GOALS, [task('1', 'pending', '[g1] Follow-up')], { taskId: '1', subject: '[g1] Follow-up check' })).toBeNull()

  // Completing always passes, with a rename too; so does a description, and a task the board does not know.
  expect(updateRefusal(GOALS, TASKS, { taskId: '6', status: 'completed' })).toBeNull()
  expect(updateRefusal(GOALS, TASKS, { taskId: '6', status: 'completed', subject: 'Duplicate of #3' })).toBeNull()
  expect(updateRefusal(GOALS, TASKS, { taskId: '7', subject: 'Old done task, one line' })).toBeNull()
  expect(updateRefusal(GOALS, TASKS, { taskId: '6', description: 'more' } as never)).toBeNull()
  expect(updateRefusal(GOALS, TASKS, { taskId: '99', status: 'in_progress' })).toBeNull()

  expect(updateRefusal([], TASKS, { taskId: '4', status: 'in_progress' })).toBeNull()
  expect(updateRefusal(GOALS.map(g => ({ ...g, isDone: true })), TASKS, { taskId: '6', status: 'in_progress' })).toBeNull()
})

test('the start of a secondary task comes with the reminder to go back to the primary; no other call does', async () => {
  const note = (goals: readonly Goal[], tasks: readonly TaskRow[], input: Record<string, unknown>) => secondaryStartNote(goals, tasks, input)
  expect(note(GOALS, TASKS, { taskId: '4', status: 'in_progress' })).toBe(
    'Task #4 is work of the secondary goal g3. Work on it only while every open task of the primary goal g2 waits (on the person, CI, a review, a deploy, a subagent), and go back to g2 as soon as one of its tasks can go on.',
  )
  // A task tagged into the secondary in the same call that starts it.
  expect(note(GOALS, TASKS, { taskId: '6', subject: '[g3] Old task', status: 'in_progress' })).toContain('Task #6 is work of the secondary goal g3')
  // The primary's, [no-goal], a later goal's, one in progress already, a completion, a rename alone, an unknown task: no note.
  expect(note(GOALS, TASKS, { taskId: '3', status: 'in_progress' })).toBeNull()
  expect(note(GOALS, TASKS, { taskId: '5', status: 'in_progress' })).toBeNull()
  expect(note(GOALS, TASKS, { taskId: '8', status: 'in_progress' })).toBeNull()
  expect(note(GOALS, [task('4', 'in_progress', '[g3] Re-read wrong texts')], { taskId: '4', status: 'in_progress' })).toBeNull()
  expect(note(GOALS, TASKS, { taskId: '4', status: 'completed' })).toBeNull()
  expect(note(GOALS, TASKS, { taskId: '4', subject: '[g3] Re-read all texts' })).toBeNull()
  expect(note(GOALS, TASKS, { taskId: '99', status: 'in_progress' })).toBeNull()
  // A task moved out of the secondary as it starts gets no note; one open goal has no secondary.
  expect(note(GOALS, TASKS, { taskId: '4', subject: '[g2] Re-read wrong texts', status: 'in_progress' })).toBeNull()
  expect(note(GOALS.slice(0, 2), [task('4', 'pending', '[g2] X')], { taskId: '4', status: 'in_progress' })).toBeNull()
})

test("a task the person makes in the pane with no tag gets the primary goal's, a finding's task [no-goal]", async () => {
  expect(paneSubject(' Build it ', GOALS, 'primary')).toBe('[g2] Build it')
  expect(paneSubject('Leak in the poll', GOALS, 'no-goal')).toBe('[no-goal] Leak in the poll')
  expect(paneSubject('[g3] For later', GOALS, 'primary')).toBe('[g3] For later')
  expect(paneSubject('[no-goal] Check', GOALS, 'primary')).toBe('[no-goal] Check')
  expect(paneSubject('[WIP] Draft', GOALS, 'primary')).toBe('[g2] [WIP] Draft')
  expect(paneSubject('Build it', [], 'primary')).toBe('Build it')
})

test('tasks are counted by what they are filed under; the summary and the definition name the ones with no tag', async () => {
  const counts = countsByTag(TASKS, GOALS)
  expect(counts.get('g1')).toEqual({ open: 0, done: 1 })
  expect(counts.get('g2')).toEqual({ open: 2, done: 0 })
  expect(counts.get(NO_GOAL)).toEqual({ open: 1, done: 0 })
  expect(counts.get(UNTAGGED)).toEqual({ open: 1, done: 1 })
  expect(tasksOf(TASKS, GOALS, 'g2').map(t => t.id)).toEqual(['2', '3'])
  expect(summaryLine(TASKS, GOALS)).toBe('Primary goal g2: 2 open · secondary g3: 1 open · other goals: 1 · no goal: 1 · no tag: 1')
  expect(summaryLine([], GOALS)).toBe('Primary goal g2: 0 open · secondary g3: 0 open')
  // One open goal: no secondary part; the tasks of done goals count as other goals.
  expect(summaryLine(TASKS, GOALS.map(g => (g.id === 'g2' ? g : { ...g, isDone: true })))).toBe('Primary goal g2: 2 open · other goals: 2 · no goal: 1 · no tag: 1')
  expect(summaryLine(TASKS, [])).toBe('')
  expect(untaggedLine(TASKS, GOALS)).toBe('1 open task has no goal tag (#6): give each its tag with TaskUpdate (subject) before you start it or rename it.')
  expect(untaggedLine([...TASKS, task('9', 'pending', 'Another')], GOALS)).toContain('2 open tasks have no goal tag (#6, #9)')
  expect(untaggedLine(TASKS.slice(0, 5), GOALS)).toBeNull()
  expect(untaggedLine(TASKS, [])).toBeNull()
  expect(GOAL_TAG_RULE).toContain('The board refuses a new task without a tag')
  expect(GOAL_TAG_RULE).toContain('it refuses to start a task that is not under the primary goal, the secondary goal or [no-goal]')
  expect(GOAL_TAG_RULE).toContain('only the person ticks, moves, edits or deletes goals')
})

test("Claude's add_goal takes words, not a goal the board holds; its answer says when its tasks can start", async () => {
  expect(goalInput({ text: '  Books in the Cites list ' })).toEqual({ text: 'Books in the Cites list' })
  expect(goalInput({ text: ' ' })).toBe('A goal needs words.')
  expect(goalInput({})).toBe('A goal needs words.')
  expect(sameGoal(GOALS, ' api   MANAGER ')?.id).toBe('g2')
  expect(sameGoal(GOALS, 'API manager, part 2')).toBeUndefined()
  const added = [...GOALS, { id: 'g5', text: 'Books in the Cites list', isDone: false, by: 'claude' as const }]
  expect(addGoalResult(added, 'g5')).toContain('Added goal g5 at the end of the board\'s goals: Books in the Cites list.')
  expect(addGoalResult(added, 'g5')).toContain('The primary goal stays g2 and the secondary goal g3: g5 can be started when the goals before it are done or the person moves it up.')
  expect(addGoalResult(added, 'g5')).toContain('the board lets you start them once g5 is the primary or the secondary goal')
  expect(addGoalResult([{ id: 'g1', text: 'First', isDone: false, by: 'claude' }], 'g1')).toContain('It is the primary goal: no goal before it is open.')
  const second = [{ id: 'g1', text: 'First', isDone: false }, { id: 'g2', text: 'Second', isDone: false, by: 'claude' as const }]
  expect(addGoalResult(second, 'g2')).toContain('It is the secondary goal: work on its tasks while every open task of the primary goal g1 waits.')
  expect(ADD_GOAL_SPEC.name).toBe('add_goal')
  expect(ADD_GOAL_SPEC.description).toContain('The first goal not done is the primary goal and the next one the secondary goal')
  expect(ADD_GOAL_SPEC.description).toContain('Only the person, and a coordinator agent the person lets manage the boards, ticks, reorders, edits and deletes goals')
})
