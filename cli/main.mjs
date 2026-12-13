// The board CLI: reads the board and the tasks of every session on this
// computer, across the Claude Code accounts that share its plugin data, for an
// agent or a person outside the sessions. It changes nothing. Every answer is
// JSON on stdout: `ok: true` with the result, or `ok: false` with `error`.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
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

const USAGE = `Usage: board <command> [options]   (JSON on stdout)

  sessions [--all]              The running sessions (--all: also every board kept on this computer)
  get <session>                 One session's board, tasks (in board order) and what waits on someone
  blockers [<session>]          Open questions to the person, unconfirmed decisions, unanswered messages, open bugs
  changes --since <time> [<session>]
                                What changed after <time> (ISO time, or an age: 30m, 2h, 1d)

<session> is a session id, a unique id prefix (4 or more characters) or its name.`

const BOOLEAN_FLAGS = new Set(['all', 'help'])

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
  const boards = new Map()
  const boardOf = sessionId => {
    if (!boards.has(sessionId)) boards.set(sessionId, readBoardFile(boardDirs, sessionId))
    return boards.get(sessionId)
  }
  const describe = (sessionId, withTasks = true) => {
    const record = running.get(sessionId)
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
      },
      read,
      board,
      tasks,
      names,
    }
  }
  const candidates = () => {
    const ids = new Set([...running.keys(), ...boardIds])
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
  return { dirs, boardDirs, running, boardIds, describe, resolve }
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
  return { ok: true, session: row.session, board: row.board, tasks: row.tasks, ...summary(row.board, row.tasks), blockers: blockers(row.board) }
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
    throw new UsageError(`Unknown command "${command}".`)
  } catch (error) {
    const isUsage = error instanceof UsageError
    return {
      code: isUsage ? 2 : 1,
      value: { ok: false, error: String(error?.message ?? error), ...(error?.candidates?.length ? { candidates: error.candidates } : {}), ...(isUsage ? { usage: USAGE } : {}) },
    }
  }
}
