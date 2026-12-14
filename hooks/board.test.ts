import { expect, test } from 'claude-code/testing'

import type { Decision, Finding, MessageEntry, TaskRow } from '../types'
import {
  addChange,
  BLOCKER_QUESTION_KEPT,
  BRIEF_KEPT,
  CLOSE_FINDING_LINE,
  DECISIONS_IN_FULL,
  DEFINITION_BUDGET,
  decisionBrief,
  definitionText,
  FINDING_TITLE_KEPT,
  SEARCH_FINDINGS_LINE,
  GOAL_RULES_VERSION,
  goalsRule,
  isRuleTellingOld,
  dropSent,
  EMPTY_BOARD,
  hasTracked,
  mergeNote,
  OTHER_WORK_RULE,
  SECONDARY_RULE,
  moveGoal,
  moveTask,
  nudgeText,
  orderedTasks,
  parseBoard,
  placeInGroup,
  TASK_RULE,
  toldWaiting,
  TOOLS_NOTE,
} from './board'
import { GOAL_TAG_RULE } from './goals'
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

const decided = (n: number, question = `Question ${n}?`): Decision => ({
  id: `d${n}`,
  sourceId: '',
  question,
  options: [],
  recommendation: '',
  status: 'decided',
  answer: `answer ${n}`,
  words: '',
  by: 'person',
  isConfirmed: true,
  at: '',
  decidedAt: `2026-12-01T00:00:${String(n).padStart(2, '0')}Z`,
  movedTo: '',
})

test('the definition keeps to its budget: the newest decisions always, in full while they fit, earlier ones in short while they fit, the rest counted', async () => {
  const long = `${'long '.repeat(60)}question?`
  const decisions = [decided(1, long), decided(2), decided(3), decided(4)]
  // Room for all: the newest DECISIONS_IN_FULL in full, the earlier one in short (its question cut at BRIEF_KEPT.question).
  const text = definitionText({ ...EMPTY_BOARD, decisions }, [])
  expect(text).toContain(
    '- 4 decisions in the log; the newest are below. Search the log by words (mcp__project-board__search_decisions) before you ask the person to decide something, and before you act where they may have decided; search by an id (d12) gives that decision in full, with its options.',
  )
  expect(text).toContain(`- d1 (2026-12-01): ${long.slice(0, BRIEF_KEPT.question)}… → answer 1`)
  expect(text).not.toContain(long)
  expect(text).toContain('- d2 (2026-12-01): Question 2? → answer 2\n- d3 (2026-12-01): Question 3? → answer 3\n- d4 (2026-12-01): Question 4? → answer 4')
  expect(DECISIONS_IN_FULL).toBe(3)

  // Asked for 4 in full, with room: the long one goes whole too.
  expect(definitionText({ ...EMPTY_BOARD, decisions }, [], [], '', [], { decisionsInFull: 4 })).toContain(`- d1 (2026-12-01): ${long} → answer 1`)

  // No room at all: the newest decisionsInFull are still told, in short; the others only counted.
  const tight = definitionText({ ...EMPTY_BOARD, decisions: [decided(1), decided(2, long), decided(3)] }, [], [], '', [], { decisionsInFull: 2, budget: 0 })
  expect(tight).toContain(`- d2 (2026-12-01): ${long.slice(0, BRIEF_KEPT.question)}… → answer 2`)
  expect(tight).toContain('- d3 (2026-12-01): Question 3? → answer 3')
  expect(tight).not.toContain('- d1 (')
  expect(tight).toContain('- 3 decisions in the log; the newest are below.')

  // Once one newest decision goes in short, the older ones do too, even when one would fit whole.
  const mixed = [decided(1, 'x'.repeat(150)), decided(2, long), decided(3)]
  const room = definitionText({ ...EMPTY_BOARD, decisions: mixed }, [], [], '', [], { decisionsInFull: 3, budget: 0 }).length + 60
  const shortAfter = definitionText({ ...EMPTY_BOARD, decisions: mixed }, [], [], '', [], { decisionsInFull: 3, budget: room })
  expect(shortAfter).toContain(`- d2 (2026-12-01): ${long.slice(0, BRIEF_KEPT.question)}…`)
  expect(shortAfter).toContain(`- d1 (2026-12-01): ${'x'.repeat(BRIEF_KEPT.question)}… → answer 1`)
  // With the room for it, d1 alone would go whole.
  expect(definitionText({ ...EMPTY_BOARD, decisions: [decided(1, 'x'.repeat(150))] }, [], [], '', [], { decisionsInFull: 3, budget: room })).toContain(`${'x'.repeat(150)} → answer 1`)

  // 0 in full: none is always told; the newest go in short while they fit.
  const none = definitionText({ ...EMPTY_BOARD, decisions: [decided(1, long), decided(2)] }, [], [], '', [], { decisionsInFull: 0 })
  expect(none).toContain(`- d1 (2026-12-01): ${long.slice(0, BRIEF_KEPT.question)}…`)
  expect(none).not.toContain(long)

  // A long log stays inside the budget: the newest listed in date order, the rest counted.
  const log = Array.from({ length: 300 }, (_, n) => ({ ...decided(n + 1, `${'why '.repeat(200)}${n + 1}?`), decidedAt: `2026-12-01T00:${String(Math.floor((n + 1) / 60)).padStart(2, '0')}:${String((n + 1) % 60).padStart(2, '0')}Z` }))
  const big = definitionText({ ...EMPTY_BOARD, name: 'N', decisions: log }, [])
  expect(big.length).toBeLessThanOrEqual(DEFINITION_BUDGET)
  expect(big).toContain('- 300 decisions in the log; the newest are below.')
  expect(big).toContain('- d300 (')
  expect(big).not.toContain('- d1 (')
  const ids = [...big.matchAll(/^- d(\d+) \(/gm)].map(m => Number(m[1]))
  expect(ids).toEqual([...ids].sort((a, b) => a - b))

  // Every decision in full: no line about searching the log, as the log holds nothing more.
  const whole = definitionText({ ...EMPTY_BOARD, decisions: [decided(1), decided(2)] }, [])
  expect(whole).toContain("The person's decisions in this session (their decision log, the record; follow them, and ask before going against one):\n- d1 (2026-12-01): Question 1? → answer 1\n- d2 (2026-12-01): Question 2? → answer 2")
  expect(whole).not.toContain('decisions in the log')

  // A decision decided last is among the newest, wherever it stands in the log.
  const late = [{ ...decided(1), decidedAt: '2026-12-02T00:00:00Z' }, decided(2), decided(3)]
  const lateText = definitionText({ ...EMPTY_BOARD, decisions: late }, [], [], '', [], { decisionsInFull: 1, budget: 0 })
  expect(lateText).toContain('- d1 (2026-12-02): Question 1? → answer 1')
  expect(lateText).not.toContain('- d3 (')
})

const finding = (n: number, severity: Finding['severity'], title = `Finding ${n}`): Finding => ({
  id: `f${n}`,
  title,
  detail: `detail ${n}`,
  location: `a.ts:${n}`,
  severity,
  status: 'open',
  taskId: null,
  by: 'claude',
  at: '2026-12-01T00:00:00.000Z',
  closedBy: '',
  closeNote: '',
  closedAt: '',
})

test('open findings: the high ones in full, the others newest first while they fit, the rest counted by severity, with the search and the close', async () => {
  const findings = [finding(1, 'high', 'Leak'), finding(2, 'medium', `${'slow '.repeat(40)}path`), finding(3, 'low'), finding(4, 'medium'), { ...finding(5, 'high'), status: 'fixed' as const }]
  const all = definitionText({ ...EMPTY_BOARD, findings }, [])
  expect(all).toContain('- open finding f1 (high): Leak at a.ts:1')
  expect(all).toContain(`- open finding f2 (medium): ${'slow '.repeat(40).trim().replace(/\s+/g, ' ').slice(0, FINDING_TITLE_KEPT)}…\n- open finding f3 (low): Finding 3\n- open finding f4 (medium): Finding 4`)
  expect(all).not.toContain('f5')
  expect(all).not.toContain('not listed here')
  expect(all).toContain(`${SEARCH_FINDINGS_LINE}\n${CLOSE_FINDING_LINE}`)

  // No room: the high one still in full; the others counted by severity.
  const tight = definitionText({ ...EMPTY_BOARD, findings }, [], [], '', [], { budget: 0 })
  expect(tight).toContain('- open finding f1 (high): Leak at a.ts:1')
  expect(tight).not.toContain('- open finding f4')
  expect(tight).toContain('- 3 more open findings (2 medium, 1 low), not listed here.')
  expect(tight).toContain(SEARCH_FINDINGS_LINE)

  // Room for one line: the newest is listed, the two before it counted.
  const base = definitionText({ ...EMPTY_BOARD, findings }, [], [], '', [], { budget: 0 }).length
  const one = definitionText({ ...EMPTY_BOARD, findings }, [], [], '', [], { budget: base + 1 + '- open finding f4 (medium): Finding 4\n'.length })
  expect(one).toContain('- open finding f4 (medium): Finding 4\n- 2 more open findings (1 medium, 1 low), not listed here.')
  expect(one).not.toContain('- open finding f3')

  // None open: no line about findings at all.
  expect(definitionText({ ...EMPTY_BOARD, name: 'N', findings: [findings[4] as Finding] }, [])).not.toContain('search_findings')
})

test('what must stay is told past the budget: background, goals and their rules, pins, waits, questions to the person, unconfirmed decisions', async () => {
  const goals = [{ id: 'g1', text: 'Ship', isDone: false }]
  const question = `${'Which way? '.repeat(40)}end`
  const asked: Decision = { ...decided(7, question), status: 'open', answer: '', decidedAt: '', options: [{ label: 'A', effect: 'a way' }, { label: 'B', effect: '' }] }
  const recorded: Decision = { ...decided(8, question), by: 'claude', isConfirmed: false }
  const pins = [{ id: 'p1', line: 'p1: Shared? → Yes' }]
  const text = definitionText({ ...EMPTY_BOARD, name: 'N', background: 'B'.repeat(9000), goals, decisions: [asked, recorded] }, [], pins, 'repo', [], { budget: 0 })
  expect(text).toContain('B'.repeat(9000))
  expect(text).toContain(`- [ ] g1: Ship\nPrimary goal (the first goal not done): g1\n${goalsRule(false)}\n${GOAL_TAG_RULE}`)
  expect(text).toContain('- p1: Shared? → Yes')
  const cut = question.replace(/\s+/g, ' ')
  expect(text).toContain(`- decision d7 waits for the person: ${cut.slice(0, BLOCKER_QUESTION_KEPT)}… (options: A; B)`)
  expect(text).toContain(`- decision d8, recorded by Claude, not yet confirmed by the person: ${cut.slice(0, BRIEF_KEPT.question)}… → answer 8`)
  expect(text).not.toContain(question)
})

test('decisionBrief cuts each part to what it keeps, marks the cut, and keeps a whole part as it is', async () => {
  const d: Decision = { ...decided(1, 'Q\nsecond line'), answer: 'A'.repeat(130), words: 'my\nwords' }
  expect(decisionBrief(d, BRIEF_KEPT)).toEqual({ text: `Q second line → ${'A'.repeat(BRIEF_KEPT.answer)}…. Their words: "my words"`, isCut: true })
  expect(decisionBrief(d, { question: Infinity, answer: Infinity, words: Infinity }, true)).toEqual({ text: `"Q\\nsecond line" → "${'A'.repeat(130)}". Their words: "my\\nwords"`, isCut: false })
  // Words the same as the answer are not said twice; a decision without a question is its answer.
  expect(decisionBrief({ ...decided(2, ''), words: 'answer 2' }, BRIEF_KEPT, true)).toEqual({ text: '"answer 2"', isCut: false })
  expect(decisionBrief({ ...decided(3), words: 'w'.repeat(200) }, BRIEF_KEPT).isCut).toBe(true)
  expect(decisionBrief(decided(4, 'q'.repeat(BRIEF_KEPT.question)), BRIEF_KEPT).isCut).toBe(false)
})

test('a send with no answer is told for 24 hours, by its first 160 characters', async () => {
  const sent = (id: string, peer: string, at: string, text: string): MessageEntry => ({ id, dir: 'out', peer, address: '', text, at, isHandled: false })
  const old = sent('o1', 'old-session', '2026-12-01T00:00:00.000Z', 'An old ask')
  const fresh = sent('o2', 'new-session', '2026-12-06T12:00:00.000Z', `${'x'.repeat(200)}\nsecond line`)
  const now = '2026-12-07T00:00:00.000Z'
  expect(toldWaiting([old, fresh], now).map(m => m.id)).toEqual(['o2'])
  // No time given: all of them, as the Messages tab lists them.
  expect(toldWaiting([old, fresh]).map(m => m.id)).toEqual(['o1', 'o2'])
  // 24 hours old to the millisecond is still told; one millisecond more is not.
  expect(toldWaiting([sent('o3', 'edge', '2026-12-06T00:00:00.000Z', 'x')], now).map(m => m.id)).toEqual(['o3'])
  expect(toldWaiting([sent('o4', 'edge', '2026-12-05T23:59:59.999Z', 'x')], now)).toEqual([])
  // A time that does not parse is no proof of age.
  expect(toldWaiting([sent('o5', 'edge', '', 'x')], now).map(m => m.id)).toEqual(['o5'])

  const text = definitionText({ ...EMPTY_BOARD, messages: [old, fresh] }, [], [], '', [], { now })
  expect(text).not.toContain('old-session')
  expect(text).toContain(`- waiting on a reply from new-session to the message sent 2026-12-06T12:00:00.000Z: "${'x'.repeat(160)}…"`)
  expect(text).not.toContain('second line')

  // A board that holds only an old send has nothing to tell.
  expect(hasTracked({ ...EMPTY_BOARD, messages: [old] }, now)).toBe(false)
  expect(hasTracked({ ...EMPTY_BOARD, messages: [old] })).toBe(true)
  expect(hasTracked({ ...EMPTY_BOARD, messages: [fresh] }, now)).toBe(true)
})

test('the first goal not done is the primary goal and the next one the secondary; a board with every goal done or none names neither', async () => {
  const goals = [
    { id: 'g1', text: 'S2 from the local file', isDone: true },
    { id: 'g2', text: 'API manager', isDone: false },
    { id: 'g3', text: 'Full-text checks', isDone: false },
  ]
  const text = definitionText({ ...EMPTY_BOARD, goals }, [])
  expect(text).toContain(
    '- [x] g1: S2 from the local file\n- [ ] g2: API manager\n- [ ] g3: Full-text checks\nPrimary goal (the first goal not done): g2\nSecondary goal (the next goal not done; its tasks while every open task of the primary waits): g3\n',
  )
  expect(text).toContain(`${goalsRule(true)}\n${GOAL_TAG_RULE}\n`)
  expect(goalsRule(true)).toContain(SECONDARY_RULE)
  // One open goal: no secondary line, and the rule has no secondary part.
  const one = definitionText({ ...EMPTY_BOARD, goals: goals.map(g => (g.id === 'g3' ? { ...g, isDone: true } : g)) }, [])
  expect(one).toContain('Primary goal (the first goal not done): g2\n')
  expect(one).not.toContain('Secondary goal')
  expect(one).toContain(`${goalsRule(false)}\n${GOAL_TAG_RULE}\n`)
  expect(goalsRule(false)).not.toContain('secondary')
  // No task is open without a tag: no line about them.
  expect(text).not.toContain('no goal tag')
  // The open tasks from before the goals are named, so Claude gives each its tag.
  const tasks = [{ ...row('1', 'pending'), subject: '[g2] Rows' }, row('2', 'pending'), row('3', 'in_progress'), row('4', 'completed')]
  expect(definitionText({ ...EMPTY_BOARD, goals }, tasks)).toContain(`${GOAL_TAG_RULE}\n2 open tasks have no goal tag (#2, #3): give each its tag with TaskUpdate (subject) before you start it or rename it.\n`)
  expect(definitionText({ ...EMPTY_BOARD, goals: goals.map(g => ({ ...g, isDone: true })) }, tasks)).not.toContain(GOAL_TAG_RULE)
  // A goal Claude added keeps its mark through the board file; the person's carry none.
  const stored = JSON.stringify({ version: 2, sessionId: 's1', goals: [...goals, { id: 'g4', text: 'Books', isDone: false, by: 'claude' }, { id: 'g5', text: 'Odd', isDone: false, by: 'someone' }] })
  expect(parseBoard(stored, 's1')?.goals.slice(2)).toEqual([
    { id: 'g3', text: 'Full-text checks', isDone: false },
    { id: 'g4', text: 'Books', isDone: false, by: 'claude' },
    { id: 'g5', text: 'Odd', isDone: false },
  ])
  expect(OTHER_WORK_RULE).toContain('is not started unless the person tells you to start it')
  expect(OTHER_WORK_RULE).toContain('mcp__project-board__note_finding')
  expect(SECONDARY_RULE).toContain('go back to the primary goal as soon as one of its tasks can go on')
  expect(definitionText({ ...EMPTY_BOARD, goals: goals.map(g => ({ ...g, isDone: true })) }, [])).not.toContain('Primary goal')
  expect(definitionText({ ...EMPTY_BOARD, name: 'N' }, [])).not.toContain('Primary goal')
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

test('with a primary and a secondary goal open, the idle nudge names the order; else it says what it said before', async () => {
  const goals = [
    { id: 'g1', text: 'Ship stage 1', isDone: false },
    { id: 'g2', text: 'Ship stage 2', isDone: false },
  ]
  const tasks = [{ ...row('1', 'pending'), subject: '[g1] Build' }, { ...row('2', 'pending'), subject: '[g2] Later' }]
  const two = nudgeText(10, tasks, [], goals)
  expect(two).toContain('Go on with them now: the tasks of the primary goal g1 first. When every open g1 task waits on the person or on something outside this session (a decision, CI, a review, a deploy, a subagent), work on the tasks of the secondary goal g2, and go back to g1 as soon as one of its tasks can go on.')
  expect(two).toContain('If every open task waits on the person or on something outside this session, say so in one line and stop.')
  expect(two).toContain(TASK_RULE)
  // The primary's tasks come first, then the secondary's, then the rest; each in the person's order.
  const mixed = [
    { ...row('1', 'pending'), subject: '[no-goal] Deploy check' },
    { ...row('2', 'pending'), subject: '[g2] Later' },
    { ...row('3', 'in_progress'), subject: '[g1] Build' },
    { ...row('4', 'pending'), subject: '[g1] Test' },
  ]
  const listed = (text: string) => text.split('\n').filter(line => line.startsWith('- #')).map(line => line.slice(2, 4))
  expect(listed(nudgeText(10, mixed, ['1', '2', '4', '3'], goals))).toEqual(['#3', '#4', '#2', '#1'])
  expect(listed(nudgeText(10, mixed, ['1', '2', '4', '3'], goals.slice(0, 1)))).toEqual(['#3', '#1', '#2', '#4'])
  const plain = 'Go on with them now. Start subagents in the background'
  expect(nudgeText(10, tasks, [])).toContain(plain)
  expect(nudgeText(10, tasks, [], goals.slice(0, 1))).toContain(plain)
  expect(nudgeText(10, tasks, [], goals.map(g => ({ ...g, isDone: true })))).toContain(plain)
})

test('a session told goal rules older than these is told again while a goal is open; the board file keeps what it was told', async () => {
  const goals = [{ id: 'g1', text: 'Ship stage 1', isDone: false }]
  expect(isRuleTellingOld({ ...EMPTY_BOARD, goals })).toBe(true)
  expect(isRuleTellingOld({ ...EMPTY_BOARD, goals, rulesTold: 'goals-1' })).toBe(true)
  expect(isRuleTellingOld({ ...EMPTY_BOARD, goals, rulesTold: GOAL_RULES_VERSION })).toBe(false)
  expect(isRuleTellingOld({ ...EMPTY_BOARD, goals: goals.map(g => ({ ...g, isDone: true })) })).toBe(false)
  expect(isRuleTellingOld({ ...EMPTY_BOARD, name: 'N' })).toBe(false)
  expect(parseBoard(JSON.stringify({ version: 2, sessionId: 's1', rulesTold: GOAL_RULES_VERSION }), 's1')?.rulesTold).toBe(GOAL_RULES_VERSION)
  expect(parseBoard(JSON.stringify({ version: 2, sessionId: 's1' }), 's1')?.rulesTold).toBe('')
})

test('the idle nudge and the first note carry the task rule', async () => {
  expect(nudgeText(10, [row('1', 'pending')], [])).toContain(TASK_RULE)
  expect(TOOLS_NOTE.endsWith(TASK_RULE)).toBe(true)
  expect(TASK_RULE).toContain('Never delete a task')
  // A completed task stays (d13), with a description of one line.
  expect(TASK_RULE).toContain('When you mark a task completed, cut its description to one line')
})

test("only the engine's delete is Claude's: the pane's own delete and other updates pass", async () => {
  expect(isClaudeDelete({ tool: 'TaskUpdate', taskId: '1', status: 'deleted' }, 'engine')).toBe(true)
  expect(isClaudeDelete({ tool: 'TaskUpdate', taskId: '1', status: 'deleted' }, 'project-board')).toBe(false)
  expect(isClaudeDelete({ tool: 'TaskUpdate', taskId: '1', status: 'completed' }, 'engine')).toBe(false)
  expect(isClaudeDelete({ tool: 'TaskUpdate', taskId: '1', subject: 'x' }, 'engine')).toBe(false)
})
