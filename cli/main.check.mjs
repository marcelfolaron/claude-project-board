// End-to-end check of the board CLI: runs cli/board as a caller would, against
// a made-up home folder. Run: node --test cli/main.check.mjs (Node 22.18+).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { register } from 'node:module'
import { join } from 'node:path'
import { after, test } from 'node:test'

// The board's own request reader, to check that what the CLI writes is what the board accepts.
register('./ts-resolve.mjs', import.meta.url)
const { parseRequest } = await import('../hooks/requests.ts')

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

function boardWith(env, ...args) {
  const ran = spawnSync(process.execPath, [BOARD_CLI, ...args], { env: { HOME, PATH: process.env.PATH, ...env }, encoding: 'utf8' })
  return { code: ran.status, out: JSON.parse(ran.stdout), err: ran.stderr }
}
const board_ = (...args) => boardWith({}, ...args)
const requestFile = (sid, id) => join(data, 'requests', sid, `${id}.json`)
const receiptFile = (sid, id) => join(data, 'receipts', sid, `${id}.json`)
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const withoutAt = ({ at: _at, ...rest }) => rest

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

test('the board version the CLI expects is the plugin version', () => {
  const plugin = readJson(new URL('../.claude-plugin/plugin.json', import.meta.url).pathname)
  const source = readFileSync(new URL('../hooks/requests.ts', import.meta.url).pathname, 'utf8')
  assert.equal(/export const BOARD_VERSION = '([^']+)'/.exec(source)?.[1], plugin.version)
})

test('timings gives the sums each board wrote, by session, newest first; one session by id; a note when there are none', () => {
  const none = board_('timings')
  assert.equal(none.code, 0)
  assert.deepEqual(none.out.sessions, [])
  assert.match(none.out.note, /option timings/)
  const ops = { scan: { n: 2, ms: 3.5, maxMs: 2, size: 0, maxSize: 0 }, 'note.definition': { n: 1, ms: 0, maxMs: 0, size: 6200, maxSize: 6200 } }
  write(join(data, 'timings', `${RUNNING}.json`), json({ sessionId: RUNNING, boardVersion: '0.11.0', since: '2026-12-14T00:00:00.000Z', at: '2026-12-14T00:02:00.000Z', ops }))
  write(join(data, 'timings', `${OLD}.json`), json({ sessionId: OLD, boardVersion: '0.11.0', since: '2026-12-13T00:00:00.000Z', at: '2026-12-13T00:01:00.000Z', ops: {} }))
  write(join(data, 'timings', 'not-a-session.json'), '{}')
  const all = board_('timings')
  assert.deepEqual(all.out.sessions.map(s => [s.sessionId, s.at]), [[RUNNING, '2026-12-14T00:02:00.000Z'], [OLD, '2026-12-13T00:01:00.000Z']])
  assert.deepEqual(all.out.sessions[0].ops, ops)
  assert.equal(all.out.sessions[0].name, 'paper-metadata')
  // By id: the fixture's two boards share their name and their first characters.
  const one = board_('timings', RUNNING)
  assert.deepEqual(one.out.sessions.map(s => s.sessionId), [RUNNING])
  rmSync(join(data, 'timings'), { recursive: true, force: true })
})

test('get gives the goals revision a goal change can carry', () => {
  assert.match(board_('get', 'paper-metadata').out.goalsRevision, /^[0-9a-f]{8}$/)
})

test('a running board that has written only its presence file can be named by its id', () => {
  const fresh = 'eeee5555-0000-4000-8000-000000000005'
  write(join(data, 'presence', `${fresh}.json`), json({ sessionId: fresh, boardVersion: '0.9.0', coordinatorChanges: true, at: new Date().toISOString() }))
  const { code, out } = board_('get', fresh)
  rmSync(join(data, 'presence', `${fresh}.json`))
  assert.equal(code, 0)
  assert.deepEqual([out.session.sessionId, out.session.board], [fresh, 'none'])
})

test('a change to a running session whose board did not report is sent and waits (exit 3), as the board reads it', () => {
  const { code, out } = board_('goal', 'add', 'paper-metadata', 'Captions', 'kept', '--top', '--wait', '0', '--request-id', 'g-add-1')
  assert.equal(code, 3)
  assert.equal(out.status, 'queued')
  assert.match(out.note, /did not report/)
  assert.deepEqual(withoutAt(readJson(requestFile(RUNNING, 'g-add-1'))), { id: 'g-add-1', kind: 'goal.add', text: 'Captions kept', top: true, by: 'coordinator' })
})

test('a receipt answers: applying is no answer yet; receipt gives the answer and removes the request file; the same id gives it again without sending', () => {
  write(receiptFile(RUNNING, 'g-add-1'), json({ requestId: 'g-add-1', sessionId: RUNNING, kind: 'goal.add', status: 'applying', reason: '', changed: [] }))
  const applying = board_('receipt', 'paper-metadata', 'g-add-1')
  assert.equal(applying.code, 3)
  assert.match(applying.out.note, /applying/)
  write(receiptFile(RUNNING, 'g-add-1'), json({ requestId: 'g-add-1', sessionId: RUNNING, kind: 'goal.add', status: 'applied', reason: '', changed: ['goals now: …'] }))
  const asked = board_('receipt', 'paper-metadata', 'g-add-1')
  assert.equal(asked.code, 0)
  assert.equal(asked.out.ok, true)
  assert.equal(existsSync(requestFile(RUNNING, 'g-add-1')), false)
  const again = board_('goal', 'add', 'paper-metadata', 'Captions kept', '--request-id', 'g-add-1')
  assert.equal(again.code, 0)
  assert.match(again.out.note, /ran before/)
  assert.equal(existsSync(requestFile(RUNNING, 'g-add-1')), false)
  assert.equal(board_('receipt', 'paper-metadata', 'nope').code, 1)
})

test('a board that reports coordinator changes off refuses at once, and nothing is sent', () => {
  const presence = join(data, 'presence', `${RUNNING}.json`)
  write(presence, json({ sessionId: RUNNING, boardVersion: '0.9.0', coordinatorChanges: false, at: new Date().toISOString() }))
  const { code, out } = board_('message', 'paper-metadata', 'hi', '--request-id', 'm-off')
  rmSync(presence)
  assert.equal(code, 1)
  assert.equal(out.status, 'refused')
  assert.match(out.error, /Coordinator changes are off/)
  assert.equal(existsSync(requestFile(RUNNING, 'm-off')), false)
})

test("rails: a session never changes its own board; a Claude Code shell changes boards only as the coordinator", () => {
  const own = boardWith({ CLAUDECODE: '1', PROJECT_BOARD_COORDINATOR: '1', CLAUDE_CODE_SESSION_ID: RUNNING }, 'task', 'add', 'paper-metadata', 'x', '--wait', '0')
  assert.equal(own.code, 1)
  assert.match(own.out.error, /does not change its own board/)
  const shell = boardWith({ CLAUDECODE: '1' }, 'task', 'add', 'paper-metadata', 'x', '--wait', '0')
  assert.equal(shell.code, 1)
  assert.match(shell.out.error, /PROJECT_BOARD_COORDINATOR=1/)
  const coordinator = boardWith({ CLAUDECODE: '1', PROJECT_BOARD_COORDINATOR: '1', CLAUDE_CODE_SESSION_ID: 'other' }, 'task', 'add', 'paper-metadata', 'x', '--wait', '0', '--request-id', 't-ok')
  assert.equal(coordinator.code, 3)
  assert.equal(existsSync(requestFile(RUNNING, 't-ok')), true)
})

test('a transfer adds the task to the target first and closes it in the source only after; run again with its id, it goes on', () => {
  const transfer = () => board_('task', 'transfer', '--from', RUNNING, '--task', '1', '--to', DEAD, '--goal', 'g1', '--request-id', 'tx1', '--wait', '0')
  const first = transfer()
  assert.equal(first.code, 3)
  assert.equal(first.out.step, 'add the task to the target session')
  assert.match(first.out.target.note, /not running/)
  assert.deepEqual(withoutAt(readJson(requestFile(DEAD, 'tx1-in'))), {
    id: 'tx1-in', kind: 'task.add', subject: 'Keep titles', goal: 'g1', description: '', from: { sessionId: RUNNING, name: 'paper-metadata', taskId: '1' }, by: 'coordinator',
  })
  assert.equal(existsSync(requestFile(RUNNING, 'tx1-out')), false)

  write(receiptFile(DEAD, 'tx1-in'), json({ requestId: 'tx1-in', sessionId: DEAD, kind: 'task.add', status: 'applied', reason: '', changed: [], task: { id: '7', subject: '[g1] Keep titles', status: 'pending' } }))
  const second = transfer()
  assert.equal(second.code, 3)
  assert.equal(second.out.step, 'close the task in the source session')
  assert.deepEqual(withoutAt(readJson(requestFile(RUNNING, 'tx1-out'))), { id: 'tx1-out', kind: 'task.move-out', task: '1', to: { sessionId: DEAD, name: 'gone-board', taskId: '7' }, by: 'coordinator' })

  write(receiptFile(RUNNING, 'tx1-out'), json({ requestId: 'tx1-out', sessionId: RUNNING, kind: 'task.move-out', status: 'applied', reason: '', changed: [] }))
  const third = transfer()
  assert.equal(third.code, 0)
  assert.equal(third.out.ok, true)
  assert.equal(third.out.step, 'done')
})

test('each change command writes the request the board reads, with every field it was given', () => {
  const cases = [
    [['goal', 'edit', 'paper-metadata', 'g2', 'DOI', 'matching', '--if-goals', 'abcd1234'], { kind: 'goal.edit', goal: 'g2', text: 'DOI matching', ifGoals: 'abcd1234' }],
    [['goal', 'move', 'paper-metadata', 'g2', 'up'], { kind: 'goal.move', goal: 'g2', to: 'up' }],
    [['goal', 'done', 'paper-metadata', 'g1'], { kind: 'goal.done', goal: 'g1', isDone: true }],
    [['goal', 'undone', 'paper-metadata', 'g1', '--if-goals', 'ffff0000'], { kind: 'goal.done', goal: 'g1', isDone: false, ifGoals: 'ffff0000' }],
    [['goal', 'delete', 'paper-metadata', 'g2'], { kind: 'goal.delete', goal: 'g2' }],
    [['goal', 'add', 'paper-metadata', 'Captions'], { kind: 'goal.add', text: 'Captions', top: false }],
    [['task', 'add', 'paper-metadata', 'Match', 'DOIs', '--description', 'Steps', '--owner', 'agent-1'], { kind: 'task.add', subject: 'Match DOIs', goal: '', description: 'Steps', owner: 'agent-1' }],
    [['task', 'edit', 'paper-metadata', '2', '--subject', 'Later', '--goal', 'no-goal', '--description', 'D', '--status', 'completed', '--owner', 'o'], { kind: 'task.edit', task: '2', subject: 'Later', goal: 'no-goal', description: 'D', status: 'completed', owner: 'o' }],
    [['task', 'delete', 'paper-metadata', '2'], { kind: 'task.delete', task: '2' }],
    [['message', 'paper-metadata', 'Take', '#80', 'next.'], { kind: 'message', text: 'Take #80 next.' }],
  ]
  cases.forEach(([args, expected], n) => {
    const id = `map-${n}`
    const { code, out } = board_(...args, '--wait', '0', '--request-id', id)
    assert.equal(code, 3, `${args.join(' ')}: ${JSON.stringify(out)}`)
    const text = readFileSync(requestFile(RUNNING, id), 'utf8')
    assert.deepEqual(parseRequest(text, id), { id, ...expected }, args.join(' '))
    rmSync(requestFile(RUNNING, id))
  })
  const badMove = board_('goal', 'move', 'paper-metadata', 'g2', 'bottom', '--wait', '0')
  assert.equal(badMove.code, 2)
})
