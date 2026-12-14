// The board CLI: reads the board and the tasks of every session on this
// computer, across the Claude Code accounts that share its plugin data, for an
// agent or a person outside the sessions such as a coordinator. It changes a
// board only by asking the board in that session (a request file, answered by
// a receipt; hooks/requests.ts). Every answer is JSON on stdout: `ok: true`
// with the result, or `ok: false` with `error` or the request's `status`.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  CHANGES_MISS,
  accountOf,
  blockers,
  changesSince,
  hasBlockers,
  inBoardOrder,
  isWorthListing,
  parseSince,
  readBoard,
  readSessionRecord,
  resolveSession,
  summary,
  taskView,
} from '../hooks/coordinator.ts'
import { isTaskFileName, parseTaskFile } from '../hooks/tasks.ts'
import { readTag } from '../hooks/goals.ts'
import { BOARD_VERSION, COORDINATOR_OFF, REQUEST_ID, goalsRevision } from '../hooks/requests.ts'

const USAGE = `Usage: board <command> [options]   (JSON on stdout)

  sessions [--all]              The running sessions (--all: also every board kept on this computer)
  get <session>                 One session's board, tasks (in board order) and what waits on someone
  blockers [<session>]          Open questions to the person, unconfirmed decisions, unanswered messages, open bugs
  changes --since <time> [<session>]
                                What changed after <time> (ISO time, or an age: 30m, 2h, 1d)
  timings [<session>]           How long each board's hooks and polls took and how big its notes were,
                                for the sessions where the plugin option timings is on

Changes (the board in that session applies them and answers with a receipt):

  goal add <session> <text> [--top]          goal edit <session> <goal> <text>
  goal move <session> <goal> top|up|down     goal done|undone|delete <session> <goal>
  task add <session> <subject> [--goal gN|no-goal] [--description D] [--status S] [--owner O]
  task edit <session> <task> [--subject S] [--goal gN|no-goal] [--description D] [--status S] [--owner O]
  task delete <session> <task>
  task transfer --from <session> --task <task> --to <session> [--goal gN|no-goal]
  message <session> <text>                   An instruction; an idle session starts a turn for it
  receipt <session> <request-id>             A request's receipt, or that it still waits

  Every change takes --request-id <id> (the same id never runs twice; a transfer
  run again with its id goes on where it stopped), --wait <seconds> (default 15)
  and, for a goal change, --if-goals <revision> (from get: refused if the goals changed).

<session> is a session id, a unique id prefix (4 or more characters) or its name.
Exit codes: 0 done, 1 error or refused, 2 usage, 3 sent but not applied yet (status queued).`

const BOOLEAN_FLAGS = new Set(['all', 'help', 'top'])
// How long a change waits for the board's receipt by default: the board reads
// its requests every 3 s.
const DEFAULT_WAIT_S = 15
// A board that wrote its presence file within 3 min runs (it writes it every minute).
const PRESENCE_FRESH_MS = 180_000

class UsageError extends Error {}

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const [key, value] = arg.slice(2).split(/=(.*)/s, 2)
    if (value !== undefined) flags[key] = value
    else if (BOOLEAN_FLAGS.has(key)) flags[key] = true
    else if (i + 1 < argv.length) flags[key] = argv[++i]
    else throw new UsageError(`--${key} needs a value.`)
  }
  return { positional, flags }
}

const isDir = path => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const list = path => {
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

// The same folder reached through two links counts once.
function realUnique(paths) {
  const seen = new Map()
  for (const path of paths) {
    let real
    try {
      real = realpathSync(path)
    } catch {
      continue
    }
    if (!seen.has(real)) seen.set(real, path)
  }
  return [...seen.values()]
}

// The Claude Code config folders: $CLAUDE_CONFIG_DIR, ~/.claude and each
// account folder under ~/.claude-accounts (quota-rotate's layout).
// PROJECT_BOARD_CONFIG_DIRS (colon-separated) names them instead.
function configDirs(env) {
  const home = env.HOME ?? ''
  if (env.PROJECT_BOARD_CONFIG_DIRS) return env.PROJECT_BOARD_CONFIG_DIRS.split(':').filter(isDir)
  const dirs = [env.CLAUDE_CONFIG_DIR, join(home, '.claude')]
  const accounts = join(home, '.claude-accounts')
  for (const name of list(accounts).sort()) {
    const dir = join(accounts, name)
    if (isDir(join(dir, 'sessions')) || isDir(join(dir, 'plugins'))) dirs.push(dir)
  }
  return [...new Set(dirs.filter(dir => typeof dir === 'string' && dir !== '' && isDir(dir)))]
}

const isAlive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

// The running sessions, from the engine's record of each process; a session
// two processes hold shows once, with the newer record and every pid.
function runningSessions(dirs) {
  const bySession = new Map()
  for (const dir of dirs) {
    const folder = join(dir, 'sessions')
    for (const name of list(folder)) {
      if (!name.endsWith('.json')) continue
      let text
      try {
        text = readFileSync(join(folder, name), 'utf8')
      } catch {
        continue
      }
      const record = readSessionRecord(text, dir)
      if (record === null || !isAlive(record.pid)) continue
      const held = bySession.get(record.sessionId)
      if (held === undefined) bySession.set(record.sessionId, { ...record, pids: [record.pid] })
      else {
        const pids = [...held.pids, record.pid]
        bySession.set(record.sessionId, record.updatedAt > held.updatedAt ? { ...record, pids } : { ...held, pids })
      }
    }
  }
  return bySession
}

function readBoardFile(boardDirs, sessionId) {
  const path = boardDirs.map(dir => join(dir, `${sessionId}.json`)).find(file => existsSync(file))
  if (path === undefined) return readBoard(null, sessionId)
  try {
    return readBoard(readFileSync(path, 'utf8'), sessionId)
  } catch (error) {
    return { state: 'unreadable', reason: String(error?.message ?? error) }
  }
}

const readJson = path => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

const olderThan = (version, than) => {
  const a = String(version).split('.').map(Number)
  const b = String(than).split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0)
  return false
}

// What the board in a session last said of itself: its version and whether it
// takes changes; null when it never wrote it (a board older than 0.9.0).
function presenceOf(boardDir, sessionId, now) {
  const p = readJson(join(boardDir, 'presence', `${sessionId}.json`))
  if (p === null || typeof p.at !== 'string') return null
  return { boardVersion: String(p.boardVersion ?? ''), coordinatorChanges: p.coordinatorChanges === true, at: p.at, isFresh: now - Date.parse(p.at) < PRESENCE_FRESH_MS }
}

function readTasks(dirs, sessionId, board) {
  const folder = realUnique(dirs.map(dir => join(dir, 'tasks', sessionId))).find(isDir)
  if (folder === undefined) return []
  const views = []
  for (const name of list(folder)) {
    if (!isTaskFileName(name)) continue
    const path = join(folder, name)
    let text
    let changedAt
    try {
      text = readFileSync(path, 'utf8')
      changedAt = statSync(path).mtime.toISOString()
    } catch {
      continue
    }
    const row = parseTaskFile(text)
    if (row === null) continue
    let owner = ''
    try {
      const raw = JSON.parse(text)
      if (typeof raw.owner === 'string') owner = raw.owner
    } catch {
      // swallow-ok: parseTaskFile read the same text
    }
    views.push(taskView(row, owner, changedAt, board))
  }
  return inBoardOrder(views, board)
}

// Everything the commands need, read once.
function survey(env) {
  const home = env.HOME ?? ''
  const dirs = configDirs(env)
  const boardDirs = realUnique(dirs.map(dir => join(dir, 'plugins', 'data', 'project-board'))).filter(isDir)
  const running = runningSessions(dirs)
  const boardIds = new Set()
  for (const dir of boardDirs) for (const name of list(dir)) if (/^[0-9a-f-]{8,}\.json$/i.test(name)) boardIds.add(name.slice(0, -5))
  // A board that runs says so in its presence file, also before it wrote a board file.
  const presenceIds = new Set()
  for (const dir of boardDirs) for (const name of list(join(dir, 'presence'))) if (/^[0-9a-f-]{8,}\.json$/i.test(name)) presenceIds.add(name.slice(0, -5))
  const boards = new Map()
  const boardOf = sessionId => {
    if (!boards.has(sessionId)) boards.set(sessionId, readBoardFile(boardDirs, sessionId))
    return boards.get(sessionId)
  }
  // The board folder a session's requests and receipts go to.
  const boardDirOf = sessionId => {
    const record = running.get(sessionId)
    const own = record ? realUnique([join(record.configDir, 'plugins', 'data', 'project-board')])[0] : undefined
    return own ?? boardDirs.find(dir => existsSync(join(dir, `${sessionId}.json`))) ?? boardDirs[0] ?? join(home, '.claude', 'plugins', 'data', 'project-board')
  }
  const describe = (sessionId, withTasks = true) => {
    const record = running.get(sessionId)
    const presence = presenceOf(boardDirOf(sessionId), sessionId, Date.now())
    const read = boardOf(sessionId)
    const board = read.state === 'ok' ? read.board : null
    const tasksDirs = record ? [record.configDir, ...dirs] : dirs
    const tasks = withTasks ? readTasks(tasksDirs, sessionId, board) : []
    const names = [board?.name ?? '', record?.name ?? ''].filter(n => n.trim() !== '')
    return {
      session: {
        sessionId,
        name: names[0] ?? '',
        isRunning: record !== undefined,
        account: record ? accountOf(record.configDir, home) : null,
        cwd: record?.cwd ?? null,
        status: record?.status ?? null,
        kind: record?.kind ?? null,
        pids: record?.pids ?? [],
        claudeVersion: record?.claudeVersion ?? null,
        board: read.state,
        ...(read.state === 'unreadable' || read.state === 'unsupported' ? { boardProblem: read.reason } : {}),
        boardChangedAt: board?.updatedAt || null,
        boardVersion: presence?.isFresh ? presence.boardVersion : null,
        coordinatorChanges: presence?.isFresh ? presence.coordinatorChanges : null,
      },
      presence,
      read,
      board,
      tasks,
      names,
    }
  }
  const candidates = () => {
    const ids = new Set([...running.keys(), ...boardIds, ...presenceIds])
    return [...ids].map(sessionId => {
      const read = boardOf(sessionId)
      const names = [read.state === 'ok' ? read.board.name : '', running.get(sessionId)?.name ?? ''].filter(n => n.trim() !== '')
      return { sessionId, names, isRunning: running.has(sessionId) }
    })
  }
  const resolve = query => {
    const found = resolveSession(candidates(), query)
    if ('error' in found) throw Object.assign(new Error(found.error), { candidates: found.candidates })
    return found.sessionId
  }
  return { dirs, boardDirs, running, boardIds, describe, resolve, boardDirOf }
}

const byNewest = (a, b) => String(b.session.boardChangedAt ?? '').localeCompare(String(a.session.boardChangedAt ?? ''))

function sessionsCommand(world, flags) {
  const rows = [...world.running.keys()].map(id => world.describe(id))
  if (flags.all === true) {
    for (const id of world.boardIds) {
      if (world.running.has(id)) continue
      const row = world.describe(id, false)
      if (row.board !== null && isWorthListing(row.board)) rows.push(row)
      else if (row.read.state === 'unreadable' || row.read.state === 'unsupported') rows.push(row)
    }
  }
  const sorted = [...rows.filter(r => r.session.isRunning).sort(byNewest), ...rows.filter(r => !r.session.isRunning).sort(byNewest)]
  return {
    ok: true,
    sessions: sorted.map(r => ({ ...r.session, ...summary(r.board, r.tasks), ...(r.session.isRunning ? {} : { taskCounts: null }), blockers: count(blockers(r.board)) })),
  }
}

const count = b => ({ openQuestions: b.openQuestions.length, toConfirm: b.toConfirm.length, waitingOn: b.waitingOn.length, findings: b.findings.length })

function getCommand(world, positional) {
  if (positional.length !== 1) throw new UsageError('get takes one session.')
  const row = world.describe(world.resolve(positional[0]))
  return {
    ok: true,
    session: row.session,
    board: row.board,
    goalsRevision: row.board ? goalsRevision(row.board.goals) : null,
    tasks: row.tasks,
    ...summary(row.board, row.tasks),
    blockers: blockers(row.board),
  }
}

function blockersCommand(world, positional) {
  if (positional.length > 1) throw new UsageError('blockers takes at most one session.')
  const ids = positional.length === 1 ? [world.resolve(positional[0])] : [...world.running.keys()]
  const rows = ids.map(id => world.describe(id, false)).map(r => ({ session: r.session, ...blockers(r.board) }))
  return { ok: true, sessions: positional.length === 1 ? rows : rows.filter(r => hasBlockers(r)) }
}

const mtimeAfter = (path, since) => {
  try {
    return statSync(path).mtimeMs > since
  } catch {
    return false
  }
}

function changesCommand(world, positional, flags, now) {
  if (typeof flags.since !== 'string') throw new UsageError('changes needs --since <time>.')
  const since = parseSince(flags.since, now)
  if (since === null) throw new UsageError(`--since "${flags.since}" is not an ISO time or an age such as 30m, 2h or 1d.`)
  if (positional.length > 1) throw new UsageError('changes takes at most one session.')
  let ids
  if (positional.length === 1) ids = [world.resolve(positional[0])]
  else {
    const touched = new Set(world.running.keys())
    for (const id of world.boardIds) if (world.boardDirs.some(dir => mtimeAfter(join(dir, `${id}.json`), since))) touched.add(id)
    for (const folder of realUnique(world.dirs.map(dir => join(dir, 'tasks'))))
      for (const id of list(folder)) if (mtimeAfter(join(folder, id), since)) touched.add(id)
    ids = [...touched]
  }
  const rows = ids.map(id => world.describe(id)).map(r => ({ session: r.session, ...changesSince(r.board, r.tasks, since) }))
  const changed = r => r.boardChangedAt !== null || r.tasks.length + r.decisions.length + r.findings.length + r.messages.length > 0
  return { ok: true, since: new Date(since).toISOString(), misses: CHANGES_MISS, sessions: positional.length === 1 ? rows : rows.filter(changed) }
}

class RefusedError extends Error {}

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// Rails, not locks: a session's own shell carries its session id and CLAUDECODE.
// A session never changes its own board this way (its goals and start rule
// stay the person's), and a Claude Code shell changes boards only as the
// coordinator, said with PROJECT_BOARD_COORDINATOR=1.
function rails(env, sessionId) {
  if (env.CLAUDE_CODE_SESSION_ID === sessionId) throw new RefusedError('A session does not change its own board through the board CLI; the person changes it in the pane.')
  if (env.CLAUDECODE && env.PROJECT_BOARD_COORDINATOR !== '1')
    throw new RefusedError('This runs inside a Claude Code session, and board changes come from the coordinator. If this session is the coordinator, set PROJECT_BOARD_COORDINATOR=1.')
}

function requestIdOf(flags, room = 0) {
  const id = flags['request-id'] ?? randomUUID()
  if (!REQUEST_ID.test(id) || id.length > 80 - room) throw new UsageError(`--request-id is letters, digits, - and _, up to ${80 - room} characters.`)
  return id
}

function waitOf(flags) {
  if (flags.wait === undefined) return DEFAULT_WAIT_S
  const seconds = Number(flags.wait)
  if (!Number.isFinite(seconds) || seconds < 0) throw new UsageError('--wait is a number of seconds, 0 or more.')
  return seconds
}

// A receipt that answers: not missing, not half written, not `applying`.
const answerAt = path => {
  const receipt = readJson(path)
  return receipt !== null && receipt.status !== 'applying' ? receipt : null
}

// The request file of an answered request: the board removes it where the
// engine can; on Claude Code 2.1.332 it cannot, so the CLI does.
const dropRequestFile = path => rmSync(path, { force: true })

const fromReceipt = (receipt, sessionId, isEarlier) => ({
  code: receipt.status === 'applied' ? 0 : 1,
  value: { ok: receipt.status === 'applied', status: receipt.status, requestId: receipt.requestId, sessionId, ...(isEarlier ? { note: 'This request id ran before: this is its receipt.' } : {}), receipt },
})

// Sends one request to the board in a session and waits for its receipt.
function send(world, env, sessionId, body, flags, requestId) {
  rails(env, sessionId)
  const dir = world.boardDirOf(sessionId)
  const receiptPath = join(dir, 'receipts', sessionId, `${requestId}.json`)
  const requestPath = join(dir, 'requests', sessionId, `${requestId}.json`)
  const earlier = answerAt(receiptPath)
  if (earlier !== null) {
    dropRequestFile(requestPath)
    return fromReceipt(earlier, sessionId, true)
  }
  const { session, presence } = world.describe(sessionId, false)
  if (session.isRunning && presence?.isFresh && !presence.coordinatorChanges) throw new RefusedError(COORDINATOR_OFF)
  if (!existsSync(requestPath) && readJson(receiptPath) === null) {
    mkdirSync(dirname(requestPath), { recursive: true })
    const part = join(dirname(requestPath), `.${requestId}.part`)
    writeFileSync(part, `${JSON.stringify({ id: requestId, ...body, by: 'coordinator', at: new Date().toISOString() }, null, 2)}\n`)
    renameSync(part, requestPath)
  }
  const deadline = Date.now() + waitOf(flags) * 1000
  for (;;) {
    const receipt = answerAt(receiptPath)
    if (receipt !== null) {
      dropRequestFile(requestPath)
      return fromReceipt(receipt, sessionId, false)
    }
    if (Date.now() >= deadline) break
    sleep(200)
  }
  const why = !session.isRunning
    ? 'The session is not running: its board applies the request when it starts.'
    : presence === null || !presence.isFresh
      ? 'The board in this session did not report: it is older than 0.9.0 or not loaded. It applies the request after /reload-plugins or a restart.'
      : olderThan(presence.boardVersion, BOARD_VERSION)
        ? `The board in this session is ${presence.boardVersion}: it applies the request after /reload-plugins.`
        : readJson(receiptPath)?.status === 'applying'
          ? 'The board is applying it. Ask again with: board receipt.'
          : 'The board has not answered yet. Ask again with: board receipt.'
  return { code: 3, value: { ok: false, status: 'queued', requestId, sessionId, note: why } }
}

const textOf = (words, what) => {
  const text = words.join(' ').trim()
  if (text === '') throw new UsageError(`Give the ${what}.`)
  return text
}

function goalCommand(world, env, positional, flags) {
  const [action, query, ...rest] = positional
  if (query === undefined) throw new UsageError('goal <add|edit|move|done|undone|delete> <session> …')
  const sessionId = world.resolve(query)
  const guard = typeof flags['if-goals'] === 'string' ? { ifGoals: flags['if-goals'] } : {}
  const [goal, ...words] = rest
  const needGoal = () => {
    if (goal === undefined) throw new UsageError(`goal ${action} needs the goal (g2).`)
    return goal
  }
  let body
  if (action === 'add') body = { kind: 'goal.add', text: textOf(rest, 'goal text'), top: flags.top === true }
  else if (action === 'edit') body = { kind: 'goal.edit', goal: needGoal(), text: textOf(words, 'goal text') }
  else if (action === 'move') {
    if (!['top', 'up', 'down'].includes(words[0] ?? '')) throw new UsageError('goal move <session> <goal> top|up|down')
    body = { kind: 'goal.move', goal: needGoal(), to: words[0] }
  }
  else if (action === 'done' || action === 'undone') body = { kind: 'goal.done', goal: needGoal(), isDone: action === 'done' }
  else if (action === 'delete') body = { kind: 'goal.delete', goal: needGoal() }
  else throw new UsageError(`Unknown goal action "${action}".`)
  return send(world, env, sessionId, { ...body, ...guard }, flags, requestIdOf(flags))
}

const taskFields = flags => ({
  ...(typeof flags.description === 'string' ? { description: flags.description } : {}),
  ...(typeof flags.status === 'string' ? { status: flags.status } : {}),
  ...(typeof flags.owner === 'string' ? { owner: flags.owner } : {}),
})

function transfer(world, env, flags) {
  for (const need of ['from', 'task', 'to']) if (typeof flags[need] !== 'string') throw new UsageError(`task transfer needs --${need}.`)
  const fromId = world.resolve(flags.from)
  const toId = world.resolve(flags.to)
  if (fromId === toId) throw new UsageError('--from and --to name the same session.')
  rails(env, fromId)
  rails(env, toId)
  const id = requestIdOf(flags, 4)
  const source = world.describe(fromId)
  const task = source.tasks.find(t => t.id === flags.task)
  if (task === undefined) throw new Error(`There is no task #${flags.task} in ${source.session.name || fromId}.`)
  const target = world.describe(toId, false)
  const add = send(world, env, toId, {
    kind: 'task.add',
    subject: readTag(task.subject, source.board?.goals ?? []).rest,
    goal: typeof flags.goal === 'string' ? flags.goal : '',
    description: task.description,
    from: { sessionId: fromId, name: source.session.name, taskId: task.id },
  }, flags, `${id}-in`)
  if (add.value.status !== 'applied')
    return { code: add.code, value: { ok: false, status: add.value.status, requestId: id, step: 'add the task to the target session', target: add.value, note: `Task #${task.id} is unchanged in the source session. Run the same command with --request-id ${id} to go on.` } }
  const moved = send(world, env, fromId, { kind: 'task.move-out', task: task.id, to: { sessionId: toId, name: target.session.name, taskId: add.value.receipt.task.id } }, flags, `${id}-out`)
  return {
    code: moved.code,
    value: { ok: moved.value.status === 'applied', status: moved.value.status, requestId: id, step: moved.value.status === 'applied' ? 'done' : 'close the task in the source session', target: add.value, source: moved.value },
  }
}

function taskCommand(world, env, positional, flags) {
  const [action, query, ...rest] = positional
  if (action === 'transfer') return transfer(world, env, flags)
  if (query === undefined) throw new UsageError('task <add|edit|delete|transfer> <session> …')
  const sessionId = world.resolve(query)
  if (action === 'add') {
    const body = { kind: 'task.add', subject: textOf(rest, 'task subject'), goal: typeof flags.goal === 'string' ? flags.goal : '', ...taskFields(flags) }
    return send(world, env, sessionId, body, flags, requestIdOf(flags))
  }
  const task = rest[0]
  if (task === undefined) throw new UsageError(`task ${action} needs the task number.`)
  if (action === 'edit') {
    const body = { kind: 'task.edit', task, ...(typeof flags.subject === 'string' ? { subject: flags.subject } : {}), ...(typeof flags.goal === 'string' ? { goal: flags.goal } : {}), ...taskFields(flags) }
    return send(world, env, sessionId, body, flags, requestIdOf(flags))
  }
  if (action === 'delete') return send(world, env, sessionId, { kind: 'task.delete', task }, flags, requestIdOf(flags))
  throw new UsageError(`Unknown task action "${action}".`)
}

function messageCommand(world, env, positional, flags) {
  const [query, ...words] = positional
  if (query === undefined) throw new UsageError('message <session> <text>')
  return send(world, env, world.resolve(query), { kind: 'message', text: textOf(words, 'message') }, flags, requestIdOf(flags))
}

// The sums each board wrote while its option timings was on (hooks/timings.ts):
// labels, counts, milliseconds and sizes, newest first.
function timingsCommand(world, positional) {
  const only = positional[0] === undefined ? null : world.resolve(positional[0])
  const rows = []
  const seen = new Set()
  for (const dir of world.boardDirs) {
    for (const name of list(join(dir, 'timings'))) {
      if (!/^[0-9a-f-]{8,}\.json$/i.test(name)) continue
      const sessionId = name.slice(0, -5)
      if (seen.has(sessionId) || (only !== null && sessionId !== only)) continue
      seen.add(sessionId)
      const file = readJson(join(dir, 'timings', name))
      if (file === null || typeof file.ops !== 'object' || file.ops === null) continue
      rows.push({ sessionId, name: world.describe(sessionId, false).session.name, boardVersion: String(file.boardVersion ?? ''), since: file.since ?? null, at: file.at ?? null, ops: file.ops })
    }
  }
  rows.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
  return {
    ok: true,
    sessions: rows,
    ...(rows.length === 0 ? { note: "No board has written timings. Turn on the plugin option timings (Record the board's timings and sizes); a session writes them once a minute." } : {}),
  }
}

function receiptCommand(world, positional) {
  const [query, requestId] = positional
  if (requestId === undefined) throw new UsageError('receipt <session> <request-id>')
  const sessionId = world.resolve(query)
  const dir = world.boardDirOf(sessionId)
  const requestPath = join(dir, 'requests', sessionId, `${requestId}.json`)
  const receipt = answerAt(join(dir, 'receipts', sessionId, `${requestId}.json`))
  if (receipt !== null) {
    dropRequestFile(requestPath)
    return fromReceipt(receipt, sessionId, false)
  }
  const applying = readJson(join(dir, 'receipts', sessionId, `${requestId}.json`))?.status === 'applying'
  if (applying || existsSync(requestPath))
    return { code: 3, value: { ok: false, status: 'queued', requestId, sessionId, note: applying ? 'The board is applying it.' : 'The board has not answered yet.' } }
  throw new Error(`No request ${requestId} for this session.`)
}

export function runBoard(argv, env, now = Date.now()) {
  try {
    const { positional, flags } = parseArgs(argv)
    const [command, ...rest] = positional
    if (command === undefined || command === 'help' || flags.help === true) return { code: command === undefined && flags.help !== true ? 2 : 0, value: { ok: command !== undefined || flags.help === true, usage: USAGE } }
    const world = survey(env)
    if (command === 'sessions') return { code: 0, value: sessionsCommand(world, flags) }
    if (command === 'get') return { code: 0, value: getCommand(world, rest) }
    if (command === 'blockers') return { code: 0, value: blockersCommand(world, rest) }
    if (command === 'changes') return { code: 0, value: changesCommand(world, rest, flags, now) }
    if (command === 'goal') return goalCommand(world, env, rest, flags)
    if (command === 'task') return taskCommand(world, env, rest, flags)
    if (command === 'message') return messageCommand(world, env, rest, flags)
    if (command === 'receipt') return receiptCommand(world, rest)
    if (command === 'timings') return { code: 0, value: timingsCommand(world, rest) }
    throw new UsageError(`Unknown command "${command}".`)
  } catch (error) {
    const isUsage = error instanceof UsageError
    return {
      code: isUsage ? 2 : 1,
      value: {
        ok: false,
        ...(error instanceof RefusedError ? { status: 'refused' } : {}),
        error: String(error?.message ?? error),
        ...(error?.candidates?.length ? { candidates: error.candidates } : {}),
        ...(isUsage ? { usage: USAGE } : {}),
      },
    }
  }
}
