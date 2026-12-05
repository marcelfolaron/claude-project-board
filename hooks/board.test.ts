import { expect, test } from 'claude-code/testing'

import type { TaskRow } from '../types'
import { addChange, definitionText, dropSent, EMPTY_BOARD, mergeNote, moveGoal, moveTask, nudgeText, orderedTasks, parseBoard, placeInGroup, TASK_RULE, TOOLS_NOTE } from './board'
import { folderSignature, isClaudeDelete, parseTaskFile } from './tasks'

const row = (id: string, status: TaskRow['status']): TaskRow => ({
  id,
  subject: `task ${id}`,
  description: '',
  activeForm: '',
  status,
  blocks: [],
  blockedBy: [],
})

test('board order first, the rest by id', async () => {
  const tasks = [row('3', 'pending'), row('10', 'pending'), row('2', 'pending'), row('1', 'pending')]
  expect(orderedTasks(tasks, ['10', 'gone', '2']).map(t => t.id)).toEqual(['10', '2', '1', '3'])
})

test('a move stays inside the status group the pane draws; ids of deleted tasks drop', async () => {
  const tasks = [row('1', 'pending'), row('2', 'completed'), row('3', 'pending'), row('4', 'in_progress')]
  expect(moveTask(tasks, ['9'], '3', 'top')).toEqual(['4', '3', '1', '2'])
  expect(moveTask(tasks, [], '1', 'up')).toEqual(['4', '1', '3', '2'])
  expect(moveTask(tasks, [], '4', 'down')).toEqual(['4', '1', '3', '2'])
  expect(moveTask(tasks, [], '1', 'down')).toEqual(['4', '3', '1', '2'])
  expect(placeInGroup(tasks, ['3'], '1')).toEqual({ at: 2, of: 2 })
})

test('goals move within the list', async () => {
  const goals = [
    { id: 'g1', text: 'a', isDone: false },
    { id: 'g2', text: 'b', isDone: true },
  ]
  expect(moveGoal(goals, 'g2', 'up').map(g => g.id)).toEqual(['g2', 'g1'])
  expect(moveGoal(goals, 'g1', 'up').map(g => g.id)).toEqual(['g1', 'g2'])
})

test('a board of a later version or another session is declined; version 1 is upgraded', async () => {
  expect(parseBoard(JSON.stringify({ ...EMPTY_BOARD, sessionId: 's1' }), 's1')?.sessionId).toBe('s1')
  // Findings: a fixed one keeps who closed it and why; one dismissed before 0.4.8 reads as the person's; a closed state's fields go with it.
  const findings = [
    { id: 'f1', title: 'a', status: 'fixed', closedBy: 'claude', closeNote: 'PR #9', closedAt: 't1' },
    { id: 'f2', title: 'b', status: 'dismissed' },
    { id: 'f3', title: 'c', status: 'open', closedBy: 'claude', closeNote: 'stale', closedAt: 't0' },
    { id: 'f4', title: 'd', status: 'resolved' },
  ]
  expect(parseBoard(JSON.stringify({ ...EMPTY_BOARD, sessionId: 's1', findings }), 's1')?.findings).toMatchObject([
    { id: 'f1', status: 'fixed', closedBy: 'claude', closeNote: 'PR #9', closedAt: 't1' },
    { id: 'f2', status: 'dismissed', closedBy: 'person', closeNote: '', closedAt: '' },
    { id: 'f3', status: 'open', closedBy: '', closeNote: '', closedAt: '' },
    { id: 'f4', status: 'open', closedBy: '' },
  ])
  expect(parseBoard(JSON.stringify({ ...EMPTY_BOARD, version: 3, sessionId: 's1' }), 's1')).toBe(null)
  const v1 = { version: 1, sessionId: 's1', name: 'N', background: '', goals: [], order: ['2'], definitionRow: 'u1', updatedAt: '' }
  expect(parseBoard(JSON.stringify(v1), 's1')).toEqual({ ...EMPTY_BOARD, sessionId: 's1', name: 'N', order: ['2'], definitionRow: 'u1' })
  expect(parseBoard(JSON.stringify({ ...EMPTY_BOARD, sessionId: 's2' }), 's1')).toBe(null)
  expect(parseBoard('{not json', 's1')).toBe(null)
})

test('a task file with an unknown status or no subject is no row', async () => {
  expect(parseTaskFile(JSON.stringify({ id: '1', subject: 's', status: 'pending' }))?.blockedBy).toEqual([])
  expect(parseTaskFile(JSON.stringify({ id: '1', subject: 's', status: 'deleted' }))).toBe(null)
  expect(parseTaskFile(JSON.stringify({ id: '1', status: 'pending' }))).toBe(null)
  expect(parseTaskFile('')).toBe(null)
})

test('the folder signature ignores the lock file', async () => {
  const a = folderSignature([{ name: '1.json', size: 3, mtimeMs: 5 }, { name: '.lock', size: 0, mtimeMs: 9 }])
  const b = folderSignature([{ name: '1.json', size: 3, mtimeMs: 5 }, { name: '.lock', size: 0, mtimeMs: 10 }])
  expect(a).toBe(b)
})

test('a later change with the same key replaces the earlier one; sent ones drop', async () => {
  const one = addChange([], { key: 'board:goals', text: 'goals now: a' })
  const two = addChange(addChange(one, { key: 'task:1:subject', text: 'x' }), { key: 'board:goals', text: 'goals now: a; b' })
  expect(two.map(c => c.text)).toEqual(['x', 'goals now: a; b'])
  expect(dropSent([...two, { key: 'new', text: 'n' }], two)).toEqual([{ key: 'new', text: 'n' }])
})

test('the definition states only what the board holds', async () => {
  const text = definitionText({ ...EMPTY_BOARD, name: 'N', order: ['2'] }, [row('1', 'pending'), row('2', 'pending')])
  expect(text).toContain('Name: N')
  expect(text).not.toContain('Background')
  expect(text).toContain('#2, #1')
})

test("a decision Claude recorded is the person's only once they confirm it", async () => {
  const d = { id: 'd1', sourceId: '', question: 'Scope?', options: [], recommendation: '', status: 'decided' as const, answer: 'per session', words: 'yes, per session', by: 'claude' as const, isConfirmed: false, at: '', decidedAt: '2026-12-01T00:00:00Z', movedTo: '' }
  const unconfirmed = definitionText({ ...EMPTY_BOARD, decisions: [d] }, [])
  expect(unconfirmed).not.toContain("The person's decisions")
  expect(unconfirmed).toContain('decision d1, recorded by Claude, not yet confirmed by the person: Scope? → per session')
  const confirmed = definitionText({ ...EMPTY_BOARD, decisions: [{ ...d, isConfirmed: true }] }, [])
  expect(confirmed).toContain("The person's decisions in this session")
  expect(confirmed).toContain('- d1 (2026-12-01): Scope? → per session. Their words: "yes, per session"')
})

test('mergeNote lists the open tasks that name a merged PR, else the ones in progress, else nothing', async () => {
  const task = (id: string, status: TaskRow['status'], subject: string, description = ''): TaskRow => ({ ...row(id, status), subject, description })
  const tasks = [
    task('1', 'pending', 'Land #649'),
    task('2', 'pending', 'Fix #6491 and https://github.com/o/r/pull/64'),
    task('3', 'completed', 'Merged #649'),
    task('4', 'in_progress', 'Build', 'waits on https://github.com/o/r/pull/649'),
    task('5', 'in_progress', 'Other work'),
  ]
  const note = mergeNote([{ number: 649, title: 'Six' }], tasks, [], true)
  expect(note).toContain('PR #649 ("Six") was merged. Open tasks that name it:\n- #4 [in progress] Build\n- #1 [pending] Land #649\n')
  expect(note).not.toContain('#2 ')
  expect(note).not.toContain('#3 ')
  expect(note).toContain('Never delete a task')
  expect(mergeNote([{ number: 649, title: 'Six' }], tasks, [], false)).toBe(note)
  // None names it: the tasks in progress, for a merge that just ran only.
  expect(mergeNote([{ number: 7, title: '' }, { number: 8, title: '' }], tasks, [], false)).toBeNull()
  expect(mergeNote([{ number: 7, title: '' }, { number: 8, title: '' }], tasks, [], true)).toContain('PRs #7, #8 were merged. No open task names them; the tasks in progress are:\n- #4 [in progress] Build\n- #5 [in progress] Other work\n')
  // Nothing in progress and none named, or nothing merged: no note.
  expect(mergeNote([{ number: 7, title: '' }], [task('1', 'pending', 'Land #6')], [], true)).toBeNull()
  expect(mergeNote([], tasks, [], true)).toBeNull()
})

test('the idle nudge and the first note carry the task rule', async () => {
  expect(nudgeText(10, [row('1', 'pending')], [])).toContain(TASK_RULE)
  expect(TOOLS_NOTE.endsWith(TASK_RULE)).toBe(true)
  expect(TASK_RULE).toContain('Never delete a task')
})

test("only the engine's delete is Claude's: the pane's own delete and other updates pass", async () => {
  expect(isClaudeDelete({ tool: 'TaskUpdate', taskId: '1', status: 'deleted' }, 'engine')).toBe(true)
  expect(isClaudeDelete({ tool: 'TaskUpdate', taskId: '1', status: 'deleted' }, 'project-board')).toBe(false)
  expect(isClaudeDelete({ tool: 'TaskUpdate', taskId: '1', status: 'completed' }, 'engine')).toBe(false)
  expect(isClaudeDelete({ tool: 'TaskUpdate', taskId: '1', subject: 'x' }, 'engine')).toBe(false)
})
