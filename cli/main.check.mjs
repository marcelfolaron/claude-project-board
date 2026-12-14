// End-to-end check of the board CLI: runs cli/board as a caller would, against
// a made-up home folder. Run: node --test cli/main.check.mjs (Node 22.18+).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const BOARD_CLI = new URL('./board', import.meta.url).pathname
const HOME = mkdtempSync(join(tmpdir(), 'board-cli-'))
after(() => rmSync(HOME, { recursive: true, force: true }))

const RUNNING = 'aaaa1111-0000-4000-8000-000000000001'
const OLD = 'aaaa1111-0000-4000-8000-000000000002'
const BROKEN = 'cccc3333-0000-4000-8000-000000000003'
const DEAD = 'dddd4444-0000-4000-8000-000000000004'
const NO_PID = 2147483646

const json = value => `${JSON.stringify(value, null, 2)}\n`
const write = (path, text) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}
const board = (sessionId, fields) => ({
  version: 2, sessionId, name: '', background: '', goals: [], order: [], definitionRow: null, messages: [], prs: [], findings: [], decisions: [],
  plan: null, agents: [], isToolsNoteSent: true, nudgedFor: '', pinsTold: '', rulesTold: '', updatedAt: '2026-12-13T09:00:00.000Z', ...fields,
})

const claude = join(HOME, '.claude')
const data = join(claude, 'plugins', 'data', 'project-board')
// The running session: this test's own pid is alive.
write(join(claude, 'sessions', `${process.pid}.json`), json({ pid: process.pid, sessionId: RUNNING, cwd: '/work', name: 'title', status: 'idle', kind: 'interactive', version: '2.1.341', updatedAt: Date.now() }))
write(join(data, `${RUNNING}.json`), json(board(RUNNING, {
  name: 'paper-metadata',
  goals: [{ id: 'g1', text: 'Metadata kept', isDone: false }, { id: 'g2', text: 'Matching', isDone: false }],
  order: ['2'],
  updatedAt: new Date().toISOString(),
  decisions: [{ id: 'd1', sourceId: '', question: 'Merge #12?', options: [{ label: 'Yes' }], recommendation: 'Yes', status: 'open', answer: '', words: '', by: 'question', isConfirmed: false, at: '2026-12-13T09:00:00.000Z', decidedAt: '', movedTo: '' }],
})))
write(join(claude, 'tasks', RUNNING, '1.json'), json({ id: '1', subject: '[g1] Keep titles', description: '', status: 'in_progress', blocks: [], blockedBy: [], owner: 'agent-7' }))
write(join(claude, 'tasks', RUNNING, '2.json'), json({ id: '2', subject: '[g2] Match DOIs', description: '', status: 'pending', blocks: [], blockedBy: [] }))
write(join(claude, 'tasks', RUNNING, '.lock'), '')
const old = new Date(Date.now() - 3 * 86_400_000)
utimesSync(join(claude, 'tasks', RUNNING, '2.json'), old, old)
// A second account whose plugins folder is a link to ~/.claude's, as quota-rotate sets it up;
// its record names a process that is gone.
const account = join(HOME, '.claude-accounts', 'admin-ultra')
mkdirSync(account, { recursive: true })
symlinkSync(join(claude, 'plugins'), join(account, 'plugins'))
write(join(account, 'sessions', `${NO_PID}.json`), json({ pid: NO_PID, sessionId: DEAD, cwd: '/gone', name: 'gone', status: 'idle', kind: 'interactive', version: '2.1.332', updatedAt: Date.now() }))
write(join(data, `${OLD}.json`), json(board(OLD, { name: 'paper-metadata', goals: [{ id: 'g1', text: 'Old goal', isDone: false }] })))
write(join(data, `${BROKEN}.json`), '{"version": 2, "sess')
write(join(data, `${DEAD}.json`), json(board(DEAD, { name: 'gone-board', goals: [{ id: 'g1', text: 'x', isDone: false }] })))

function board_(...args) {
  const ran = spawnSync(process.execPath, [BOARD_CLI, ...args], { env: { HOME, PATH: process.env.PATH }, encoding: 'utf8' })
  return { code: ran.status, out: JSON.parse(ran.stdout), err: ran.stderr }
}

test('sessions lists the running sessions only, with account, status and goals; no warning on stderr', () => {
  const { code, out, err } = board_('sessions')
  assert.equal(code, 0)
  assert.equal(err, '')
  assert.deepEqual(out.sessions.map(s => s.sessionId), [RUNNING])
  assert.deepEqual(
    { name: out.sessions[0].name, account: out.sessions[0].account, status: out.sessions[0].status, primary: out.sessions[0].primaryGoal.id, secondary: out.sessions[0].secondaryGoal.id },
    { name: 'paper-metadata', account: 'default', status: 'idle', primary: 'g1', secondary: 'g2' },
  )
  assert.deepEqual(out.sessions[0].blockers, { openQuestions: 1, toConfirm: 0, waitingOn: 0, findings: 0 })
})

test('sessions --all adds every kept board once, a linked folder read once, and a board it cannot read with the cause', () => {
  const { out } = board_('sessions', '--all')
  const byId = new Map(out.sessions.map(s => [s.sessionId, s]))
  assert.deepEqual([...byId.keys()].sort(), [RUNNING, OLD, BROKEN, DEAD].sort())
  assert.equal(out.sessions.length, 4)
  assert.equal(out.sessions[0].sessionId, RUNNING)
  assert.equal(byId.get(DEAD).isRunning, false)
  assert.equal(byId.get(BROKEN).board, 'unreadable')
  assert.match(byId.get(BROKEN).boardProblem, /^not JSON/)
})

test("get gives the board, the tasks in the board's order with their goal role and owner, and the blockers", () => {
  const { code, out } = board_('get', 'paper-metadata')
  assert.equal(code, 0)
  assert.equal(out.session.sessionId, RUNNING)
  assert.deepEqual(out.tasks.map(t => [t.id, t.goal, t.role, t.owner]), [['2', 'g2', 'secondary', ''], ['1', 'g1', 'primary', 'agent-7']])
  assert.deepEqual(out.taskCounts, { inProgress: 1, pending: 1, completed: 0 })
  assert.deepEqual(out.blockers.openQuestions.map(d => d.id), ['d1'])
  assert.equal(out.board.name, 'paper-metadata')
})

test('a prefix of two sessions is an error that lists both; an unknown name is an error; neither picks a board', () => {
  const ambiguous = board_('get', 'aaaa1111')
  assert.equal(ambiguous.code, 1)
  assert.equal(ambiguous.out.ok, false)
  assert.equal(ambiguous.out.candidates.length, 2)
  const unknown = board_('get', 'no-such-session')
  assert.equal(unknown.code, 1)
  assert.match(unknown.out.error, /No session/)
})

test('blockers lists the running sessions that wait on someone', () => {
  const { out } = board_('blockers')
  assert.deepEqual(out.sessions.map(s => [s.session.sessionId, s.openQuestions.map(d => d.id)]), [[RUNNING, ['d1']]])
})

test('changes --since gives the tasks whose file changed after it, and says what it cannot see', () => {
  const { code, out } = board_('changes', '--since', '1h')
  assert.equal(code, 0)
  const running = out.sessions.find(s => s.session.sessionId === RUNNING)
  assert.deepEqual(running.tasks.map(t => t.id), ['1'])
  assert.notEqual(running.boardChangedAt, null)
  assert.match(out.misses, /task deleted/)
})

test('a missing --since, a bad time and an unknown command are usage errors (exit 2)', () => {
  assert.equal(board_('changes').code, 2)
  assert.equal(board_('changes', '--since', 'yesterday').code, 2)
  const unknown = board_('frob')
  assert.equal(unknown.code, 2)
  assert.match(unknown.out.usage, /^Usage: board/)
})
