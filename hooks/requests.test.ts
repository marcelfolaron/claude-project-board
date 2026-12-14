import { expect, test } from 'claude-code/testing'

import type { BoardFile, PendingChange } from '../types'
import { EMPTY_BOARD, deltaText } from './board'
import {
  COORDINATOR_HEADER,
  editedSubject,
  goalChange,
  goalsRevision,
  movedInNote,
  movedOutNote,
  parseRequest,
  requestKind,
  taggedSubject,
  withNote,
  type Request,
} from './requests'

const GOALS = [
  { id: 'g1', text: 'Metadata kept', isDone: false },
  { id: 'g2', text: 'Matching', isDone: false },
]
const board = (fields: Partial<BoardFile> = {}): BoardFile => ({ ...EMPTY_BOARD, sessionId: 's1', goals: GOALS, ...fields })
const parse = (body: Record<string, unknown>, id = 'r1') => parseRequest(JSON.stringify({ id, ...body }), id)
const request = (body: Record<string, unknown>): Request => {
  const parsed = parse(body)
  if (typeof parsed === 'string') throw new Error(parsed)
  return parsed
}

test('a request reads as one of its kinds, with only the fields it takes', () => {
  expect(parse({ kind: 'goal.add', text: ' Ship it ', top: true, ifGoals: 'abc', by: 'coordinator' })).toEqual({ id: 'r1', kind: 'goal.add', text: 'Ship it', top: true, ifGoals: 'abc' })
  expect(parse({ kind: 'goal.move', goal: 'g2', to: 'top' })).toEqual({ id: 'r1', kind: 'goal.move', goal: 'g2', to: 'top' })
  expect(parse({ kind: 'goal.done', goal: 'g1', isDone: false })).toEqual({ id: 'r1', kind: 'goal.done', goal: 'g1', isDone: false })
  expect(parse({ kind: 'task.add', subject: 'Match DOIs', goal: 'g2', status: 'in_progress', owner: 'agent-1', from: { sessionId: 'a-b', name: 'x', taskId: '80' } })).toEqual({
    id: 'r1', kind: 'task.add', subject: 'Match DOIs', goal: 'g2', description: '', status: 'in_progress', owner: 'agent-1', from: { sessionId: 'a-b', name: 'x', taskId: '80' },
  })
  expect(parse({ kind: 'task.edit', task: '4', description: '' })).toEqual({ id: 'r1', kind: 'task.edit', task: '4', description: '' })
  expect(parse({ kind: 'task.move-out', task: '80', to: { sessionId: 'c-d', name: 'y', taskId: '9' } })).toEqual({ id: 'r1', kind: 'task.move-out', task: '80', to: { sessionId: 'c-d', name: 'y', taskId: '9' } })
  expect(parse({ kind: 'message', text: 'Take #80 next.' })).toEqual({ id: 'r1', kind: 'message', text: 'Take #80 next.' })
})

test('a request is refused with the reason: wrong id, unknown kind, missing words, a bad status, move or reference', () => {
  expect(parseRequest('{', 'r1')).toBe('The request is not JSON.')
  expect(typeof parse({ kind: 'message', text: 'x' }, 'r1')).toBe('object')
  expect(parseRequest(JSON.stringify({ id: 'other', kind: 'message', text: 'x' }), 'r1')).toContain('The request id must be the file name')
  expect(parse({ kind: 'goal.add', text: ' ' })).toBe('A goal needs words.')
  expect(parse({ kind: 'goal.edit', text: 'x' })).toBe('Name the goal (g2).')
  expect(parse({ kind: 'goal.move', goal: 'g1', to: 'bottom' })).toBe('A goal moves top, up or down: got "bottom".')
  expect(parse({ kind: 'goal.done', goal: 'g1' })).toBe('goal.done needs isDone: true or false.')
  expect(parse({ kind: 'task.add', subject: 'x', status: 'deleted' })).toBe('A task status is pending, in_progress or completed: got "deleted".')
  expect(parse({ kind: 'task.add', subject: 'x', from: { sessionId: 'a' } })).toContain('from names the session and task')
  expect(parse({ kind: 'task.edit', task: '4' })).toContain('task.edit changes nothing')
  expect(parse({ kind: 'task.edit', task: '4', subject: ' ' })).toContain('A task needs a subject')
  expect(parse({ kind: 'task.move-out', task: '4', to: {} })).toContain('to names the session and task')
  expect(parse({ kind: 'goal.wipe' })).toBe('Unknown request kind "goal.wipe".')
  expect(requestKind(JSON.stringify({ kind: 'goal.wipe' }))).toBe('goal.wipe')
  expect(requestKind('{')).toBe('')
})

test('the goals revision changes with any change of the goals and stays the same otherwise', () => {
  const revision = goalsRevision(GOALS)
  expect(/^[0-9a-f]{8}$/.test(revision)).toBe(true)
  expect(goalsRevision([...GOALS])).toBe(revision)
  expect(goalsRevision([GOALS[1]!, GOALS[0]!])).not.toBe(revision)
  expect(goalsRevision([{ ...GOALS[0]!, isDone: true }, GOALS[1]!])).not.toBe(revision)
  expect(goalsRevision([{ ...GOALS[0]!, text: 'Metadata kept!' }, GOALS[1]!])).not.toBe(revision)
})

test('a goal request gives the new goals and the line Claude reads', () => {
  const b = board()
  expect(goalChange(b, request({ kind: 'goal.add', text: 'Captions' }))).toEqual({
    goals: [...GOALS, { id: 'g3', text: 'Captions', isDone: false }],
    line: 'goals now: [ ] g1: Metadata kept; [ ] g2: Matching; [ ] g3: Captions',
  })
  const top = goalChange(b, request({ kind: 'goal.add', text: 'Captions', top: true }))
  expect(typeof top === 'string' ? top : top.goals.map(g => g.id)).toEqual(['g3', 'g1', 'g2'])
  const moved = goalChange(b, request({ kind: 'goal.move', goal: 'g2', to: 'top' }))
  expect(typeof moved === 'string' ? moved : moved.goals.map(g => g.id)).toEqual(['g2', 'g1'])
  const done = goalChange(b, request({ kind: 'goal.done', goal: 'g1', isDone: true }))
  expect(typeof done === 'string' ? done : done.line).toBe('goals now: [x] g1: Metadata kept; [ ] g2: Matching')
  const edited = goalChange(b, request({ kind: 'goal.edit', goal: 'g2', text: 'DOI matching' }))
  expect(typeof edited === 'string' ? edited : edited.goals[1]).toEqual({ id: 'g2', text: 'DOI matching', isDone: false })
  expect(goalChange(board({ goals: [GOALS[0]!] }), request({ kind: 'goal.delete', goal: 'g1' }))).toEqual({ goals: [], line: 'all goals removed' })
})

test('a goal request is refused when the goals changed since they were read, the goal is not there, or the board already has it', () => {
  const b = board()
  expect(typeof goalChange(b, request({ kind: 'goal.done', goal: 'g1', isDone: true, ifGoals: goalsRevision(GOALS) }))).toBe('object')
  expect(goalChange(b, request({ kind: 'goal.done', goal: 'g1', isDone: true, ifGoals: '00000000' }))).toBe(
    `The goals changed since you read them (you read revision 00000000; it is ${goalsRevision(GOALS)} now). Read them again.`,
  )
  expect(goalChange(b, request({ kind: 'goal.move', goal: 'g7', to: 'up' }))).toBe('There is no goal g7 on this board; it has g1, g2.')
  expect(goalChange(b, request({ kind: 'goal.add', text: 'matching' }))).toBe('g2 already says that.')
})

test('a task subject takes the goal named, no-goal, or with no goal named the primary goal; an unknown goal is refused', () => {
  expect(taggedSubject('Match DOIs', 'g2', GOALS)).toBe('[g2] Match DOIs')
  expect(taggedSubject('[g1] Match DOIs', 'G2', GOALS)).toBe('[g2] Match DOIs')
  expect(taggedSubject('Deploy check', 'no-goal', GOALS)).toBe('[no-goal] Deploy check')
  expect(taggedSubject('Match DOIs', '', GOALS)).toBe('[g1] Match DOIs')
  expect(taggedSubject('Match DOIs', '', [])).toBe('Match DOIs')
  expect(taggedSubject('Match DOIs', 'g9', GOALS)).toEqual({ refusal: 'There is no goal g9 on this board; it has g1, g2.' })
})

test('an edited subject keeps the task\'s goal tag; a goal named retags it; no subject and no goal keeps it', () => {
  expect(editedSubject('[g2] Match DOIs', 'Match DOIs and ISBNs', undefined, GOALS)).toBe('[g2] Match DOIs and ISBNs')
  expect(editedSubject('[g2] Match DOIs', '[no-goal] Later', undefined, GOALS)).toBe('[no-goal] Later')
  expect(editedSubject('[g2] Match DOIs', undefined, 'g1', GOALS)).toBe('[g1] Match DOIs')
  expect(editedSubject('Plain', 'Still plain', undefined, GOALS)).toBe('Still plain')
  expect(editedSubject('[g2] Match DOIs', undefined, undefined, GOALS)).toBeUndefined()
  expect(editedSubject('[g2] Match DOIs', undefined, 'g9', GOALS)).toEqual({ refusal: 'There is no goal g9 on this board; it has g1, g2.' })
})

test('a moved task says in both sessions where it went or came from', () => {
  const at = '2026-12-13T10:00:00.000Z'
  expect(movedOutNote({ sessionId: 'dbc1a720-aaaa', name: 'paper-metadata', taskId: '9' }, at)).toBe(
    'Moved to session paper-metadata (dbc1a720) as task #9 by the coordinator, 2026-12-13. Work on it there, not here.',
  )
  expect(movedInNote({ sessionId: '5d093c6d-bbbb', name: '', taskId: '80' }, at)).toBe('Moved here from session (5d093c6d), task #80, by the coordinator, 2026-12-13.')
  expect(withNote('', 'Note.')).toBe('Note.')
  expect(withNote('Steps.\n', 'Note.')).toBe('Steps.\n\nNote.')
})

test("the coordinator's changes reach Claude under their own header, never under the person's", () => {
  const changes: PendingChange[] = [
    { key: 'board:name', text: 'session name set to "x"' },
    { key: 'coord:goals', text: 'goals now: [ ] g1: a', by: 'coordinator' },
  ]
  expect(deltaText(changes)).toBe(['Project board change by the person, in the project-board pane:', '- session name set to "x"', COORDINATOR_HEADER, '- goals now: [ ] g1: a'].join('\n'))
  expect(deltaText([changes[1]!])).toBe([COORDINATOR_HEADER, '- goals now: [ ] g1: a'].join('\n'))
  expect(COORDINATOR_HEADER).toContain('not the person')
})
