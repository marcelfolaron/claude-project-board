import { expect, test } from 'claude-code/testing'

import type { BoardFile, Decision, Finding, MessageEntry, TaskRow } from '../types'
import { EMPTY_BOARD } from './board'
import {
  accountOf,
  blockers,
  changesSince,
  parseSince,
  readBoard,
  readSessionRecord,
  resolveSession,
  summary,
  taskView,
  type Candidate,
  type TaskView,
} from './coordinator'

const SID = '11111111-2222-3333-4444-555555555555'
const board = (fields: Partial<BoardFile> = {}): BoardFile => ({ ...EMPTY_BOARD, sessionId: SID, ...fields })
const GOALS = [
  { id: 'g1', text: 'Done goal', isDone: true },
  { id: 'g2', text: 'API manager', isDone: false },
  { id: 'g3', text: 'Full-text checks', isDone: false },
  { id: 'g4', text: 'Captions', isDone: false },
]
const row = (id: string, subject: string, status: TaskRow['status'] = 'pending'): TaskRow => ({ id, subject, description: '', activeForm: '', status, blocks: [], blockedBy: [] })
const decision = (fields: Partial<Decision>): Decision => ({
  id: 'd1', sourceId: '', question: 'Q?', options: [{ label: 'A', effect: '' }], recommendation: 'A', status: 'open', answer: '', words: '', by: 'question',
  isConfirmed: false, at: '2026-12-13T10:00:00.000Z', decidedAt: '', movedTo: '', ...fields,
})
const finding = (fields: Partial<Finding>): Finding => ({
  id: 'f1', title: 'Bug', detail: '', location: '', severity: 'medium', status: 'open', taskId: null, by: 'claude', at: '2026-12-13T10:00:00.000Z',
  closedBy: '', closeNote: '', closedAt: '', ...fields,
})
const message = (fields: Partial<MessageEntry>): MessageEntry => ({ id: 'm1', dir: 'out', peer: 'paper-metadata', address: '', text: 'Can you take #80?', at: '2026-12-13T10:00:00.000Z', isHandled: false, ...fields })

test('a board file reads as a board, as no file, as not JSON, or as JSON this version does not read, with the cause', () => {
  expect(readBoard(JSON.stringify(board({ name: 'x' })), SID)).toMatchObject({ state: 'ok', board: { name: 'x' } })
  expect(readBoard(null, SID)).toEqual({ state: 'none' })
  expect(readBoard('{"version": 2, "sess', SID).state).toBe('unreadable')
  expect(readBoard(JSON.stringify({ ...board(), version: 3 }), SID)).toEqual({ state: 'unsupported', reason: 'board version 3; this version reads 1 and 2' })
  expect(readBoard(JSON.stringify({ ...board(), sessionId: '' }), SID)).toEqual({ state: 'unsupported', reason: 'the session id inside is "", not the file\'s' })
})

test("the engine's record of a running process gives its session; a record without a pid or session id is skipped", () => {
  const record = readSessionRecord(JSON.stringify({ pid: 42, sessionId: SID, cwd: '/w', name: 'paper-metadata', status: 'idle', kind: 'interactive', version: '2.1.341', updatedAt: Date.parse('2026-12-13T10:00:00Z') }), '/h/.claude')
  expect(record).toEqual({ pid: 42, sessionId: SID, cwd: '/w', name: 'paper-metadata', status: 'idle', kind: 'interactive', claudeVersion: '2.1.341', updatedAt: '2026-12-13T10:00:00.000Z', configDir: '/h/.claude' })
  expect(readSessionRecord(JSON.stringify({ sessionId: SID }), '/h/.claude')).toBeNull()
  expect(readSessionRecord(JSON.stringify({ pid: 42, sessionId: '' }), '/h/.claude')).toBeNull()
  expect(readSessionRecord('not json', '/h/.claude')).toBeNull()
})

test('the account is default for ~/.claude and the folder name for an account folder', () => {
  expect(accountOf('/Users/m/.claude', '/Users/m')).toBe('default')
  expect(accountOf('/Users/m/.claude-accounts/admin-ultra/', '/Users/m')).toBe('admin-ultra')
})

const A = 'aaaa1111-0000-0000-0000-000000000001'
const A2 = 'aaaa1111-0000-0000-0000-000000000002'
const B = 'bbbb2222-0000-0000-0000-000000000003'
const C = 'cccc3333-0000-0000-0000-000000000004'
const CANDIDATES: Candidate[] = [
  { sessionId: A, names: ['paper-metadata'], isRunning: true },
  { sessionId: A2, names: ['paper-metadata'], isRunning: false },
  { sessionId: B, names: ['queues'], isRunning: true },
  { sessionId: C, names: ['queues', 'old queues'], isRunning: true },
]

test('a session is named by its id, a unique id prefix, or its name, a running session before an old board', () => {
  expect(resolveSession(CANDIDATES, A2)).toEqual({ sessionId: A2 })
  expect(resolveSession(CANDIDATES, 'bbbb')).toEqual({ sessionId: B })
  expect(resolveSession(CANDIDATES, 'Paper-Metadata')).toEqual({ sessionId: A })
  expect(resolveSession(CANDIDATES, 'old queues')).toEqual({ sessionId: C })
})

test('a query that fits more than one session is an error that lists them, never a pick', () => {
  const prefix = resolveSession(CANDIDATES, 'aaaa1111')
  expect(prefix).toMatchObject({ error: '"aaaa1111" starts the id of 2 sessions; name one by its id.' })
  expect('candidates' in prefix ? prefix.candidates : []).toEqual([`${A} (paper-metadata) running`, `${A2} (paper-metadata)`])
  expect(resolveSession(CANDIDATES, 'queues')).toMatchObject({ error: '"queues" is the name of 2 sessions; name one by its id.' })
  const oldOnly: Candidate[] = [
    { sessionId: A, names: ['x'], isRunning: false },
    { sessionId: B, names: ['x'], isRunning: false },
  ]
  expect(resolveSession(oldOnly, 'x')).toMatchObject({ error: '"x" is the name of 2 sessions; name one by its id.' })
  expect(resolveSession(CANDIDATES, 'nothing')).toEqual({ error: 'No session is named or starts with "nothing".', candidates: [] })
  expect(resolveSession(CANDIDATES, ' ')).toMatchObject({ error: 'Name a session: its id, an id prefix or its name.' })
})

test("a task view carries its goal tag and the goal's role now", () => {
  const b = board({ goals: GOALS })
  const role = (subject: string) => taskView(row('1', subject), '', '', b)
  expect(role('[g2] Gate')).toMatchObject({ goal: 'g2', role: 'primary' })
  expect(role('[g3] Checks')).toMatchObject({ goal: 'g3', role: 'secondary' })
  expect(role('[g4] Captions')).toMatchObject({ goal: 'g4', role: 'other' })
  expect(role('[g1] Old')).toMatchObject({ goal: 'g1', role: 'other' })
  expect(role('[g9] Gone')).toMatchObject({ goal: 'g9', role: 'other' })
  expect(role('[no-goal] Deploy check')).toMatchObject({ goal: '', role: 'no-goal' })
  expect(role('Plain')).toMatchObject({ goal: '', role: 'untagged' })
  expect(taskView(row('1', '[g2] Gate'), 'agent-1', '2026-12-13T10:00:00.000Z', null)).toMatchObject({ owner: 'agent-1', changedAt: '2026-12-13T10:00:00.000Z', role: 'other' })
})

test('the summary names the primary and secondary goals and counts the tasks by status', () => {
  const tasks = [row('1', '[g2] a', 'in_progress'), row('2', '[g3] b'), row('3', '[g2] c', 'completed')].map(r => taskView(r, '', '', board({ goals: GOALS })))
  expect(summary(board({ goals: GOALS }), tasks)).toEqual({
    primaryGoal: { id: 'g2', text: 'API manager' },
    secondaryGoal: { id: 'g3', text: 'Full-text checks' },
    goalsOpen: 3,
    taskCounts: { inProgress: 1, pending: 1, completed: 1 },
  })
  expect(summary(null, [])).toMatchObject({ primaryGoal: null, secondaryGoal: null, goalsOpen: 0 })
})

test('blockers are open questions, unconfirmed decisions of Claude, unanswered messages and bugs not closed', () => {
  const b = board({
    decisions: [
      decision({ id: 'd1' }),
      decision({ id: 'd2', status: 'decided', answer: 'A', by: 'person' }),
      decision({ id: 'd3', status: 'decided', answer: 'A', by: 'claude', isConfirmed: false }),
      decision({ id: 'd4', status: 'decided', answer: 'A', by: 'claude', isConfirmed: true }),
      decision({ id: 'd5', movedTo: 'p2' }),
      decision({ id: 'd6', status: 'withdrawn' }),
    ],
    messages: [message({ id: 'm1' }), message({ id: 'm2', peer: 'queues' }), message({ id: 'm3', dir: 'in', peer: 'queues', text: 'done' })],
    findings: [finding({ id: 'f1' }), finding({ id: 'f2', status: 'tasked', taskId: '7' }), finding({ id: 'f3', status: 'fixed' }), finding({ id: 'f4', status: 'dismissed' })],
  })
  const found = blockers(b)
  expect(found.openQuestions.map(d => d.id)).toEqual(['d1'])
  expect(found.toConfirm.map(d => d.id)).toEqual(['d3'])
  expect(found.waitingOn.map(m => m.id)).toEqual(['m1'])
  expect(found.findings.map(f => f.id)).toEqual(['f1', 'f2'])
  expect(blockers(null)).toEqual({ openQuestions: [], toConfirm: [], waitingOn: [], findings: [] })
})

test('changes after a time: tasks by their file time, entries by their own times, and the goals as they are when the board changed', () => {
  const since = Date.parse('2026-12-13T12:00:00Z')
  const before = '2026-12-13T11:00:00.000Z'
  const later = '2026-12-13T13:00:00.000Z'
  const b = board({
    goals: GOALS,
    updatedAt: later,
    decisions: [decision({ id: 'd1', at: before }), decision({ id: 'd2', at: before, status: 'decided', decidedAt: later }), decision({ id: 'd3', at: later })],
    findings: [finding({ id: 'f1', at: before }), finding({ id: 'f2', at: before, status: 'fixed', closedAt: later })],
    messages: [message({ id: 'm1', at: before }), message({ id: 'm2', at: later })],
  })
  const tasks: TaskView[] = [taskView(row('1', '[g2] a'), '', before, b), taskView(row('2', '[g2] b'), '', later, b)]
  const changes = changesSince(b, tasks, since)
  expect(changes.boardChangedAt).toBe(later)
  expect(changes.goals).toEqual(GOALS)
  expect(changes.tasks.map(t => t.id)).toEqual(['2'])
  expect(changes.decisions.map(d => d.id)).toEqual(['d2', 'd3'])
  expect(changes.findings.map(f => f.id)).toEqual(['f2'])
  expect(changes.messages.map(m => m.id)).toEqual(['m2'])
  const quiet = changesSince({ ...b, updatedAt: before }, tasks, since)
  expect(quiet.boardChangedAt).toBeNull()
  expect(quiet.goals).toBeNull()
})

test('a time is an ISO time or an age in minutes, hours or days; anything else is refused', () => {
  const now = Date.parse('2026-12-13T12:00:00Z')
  expect(parseSince('30m', now)).toBe(now - 30 * 60_000)
  expect(parseSince('2h', now)).toBe(now - 2 * 3_600_000)
  expect(parseSince('1d', now)).toBe(now - 86_400_000)
  expect(parseSince('2026-12-13T10:00:00Z', now)).toBe(Date.parse('2026-12-13T10:00:00Z'))
  expect(parseSince('yesterday', now)).toBeNull()
  expect(parseSince('5w', now)).toBeNull()
})
