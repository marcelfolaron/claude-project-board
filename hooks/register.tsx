// project-board: a pane with every task of the session and a per-session
// project definition (name, background, goals) that Claude reads.
//
// Claude gets the board only as rows `$.session.append` adds: the full
// definition at the first turn that has one and again when a compaction has
// dropped the row that carried it (checked at each main `turn.start`, the one
// per-turn hook sec-default leaves a person's mod), and one note per burst of
// changes the person makes in the pane. The prompt and compaction hooks are
// not used: sec-default skips them for a person's mod.
//
// Messages between sessions are read from the conversation's own rows at each
// turn start (the rows since the last one read), never from a delivery hook:
// the board only logs them, and no hook of it sits on a delivery or a tool.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { AgentDetail, AgentEntry, BoardFile, Decision, Finding, MessageEntry, PendingChange, Peer, PlanText, PrEntry, ProjectDecision, ProjectLog, TaskRow, TaskStatus, TaskTools, TurnState, View } from '../types'
import {
  EMPTY_BOARD,
  INITIAL_VIEW,
  BRIEF_KEPT,
  CHANGE_QUESTION_KEPT,
  DECISIONS_IN_FULL,
  DELETE_REFUSAL,
  decisionBrief,
  firstLine,
  mergeNote,
  addChange,
  definitionText,
  deltaText,
  dropSent,
  hasTracked,
  nudgeText,
  openTasksSignature,
  TOOLS_NOTE,
  isBoardEmpty,
  moveGoal,
  moveTask,
  newGoalId,
  openOrder,
  orderedTasks,
  parseBoard,
  placeInGroup,
  quote,
  GOAL_RULES_VERSION,
  isRuleTellingOld,
} from './board'
import type { Move } from './board'
import { agentCall, agentsFromRows, fromLive, isLive, isWorking, lostAgentsText, mergeAgents } from './agents'
import type { LiveAgent } from './agents'
import { LOG_DECISION_SPEC, SEARCH_DECISIONS_SPEC, appendDecisions, decisionInput, decisionResultLine, decisionsFromRows, isIdQuery, isStanding, projectResultLine, searchDecisions } from './decisions'
import { asVersionedRead, fromSessionDecision, newProjectId, parsePinsTold, parseProjectLog, pinChangeText, pinRows, projectEntry, repoName } from './project'
import type { PinRow } from './project'
import { CLOSE_FINDING_SPEC, NOTE_FINDING_SPEC, SEARCH_FINDINGS_SPEC, closeInput, closedByTasks, closedFinding, findingInput, findingResultLine, findingTask, isClosed, isFindingId, isSeverity, newFindingId, reopenedFinding, searchFindings } from './findings'
import { ADD_GOAL_SPEC, addGoalResult, createRefusal, goalInput, paneSubject, primaryGoal, sameGoal, secondaryStartNote, updateRefusal } from './goals'
import { clip, messagesFromRows, peersFromListing, replyTarget } from './messages'
import type { RowLike } from './messages'
import { boardPane } from './pane'
import type { PaneActions } from './pane'
import { expandHome, lineChanges, planFromRows } from './plan'
import { DEFAULT_CODEX_MARKER, MERGE_VIEW_FIELDS, PR_VIEW_FIELDS, applyPrView, isOpenPr, mergeTargets, mergedSince, newPr, prTarget, prsFromRows } from './prs'
import { STATUS_LABEL, folderSignature, isClaudeDelete, isTaskFileName, parseTaskFile, sameRows } from './tasks'
import { addTiming, timingsFileText } from './timings'
import type { TimingLabel, Timings } from './timings'
import {
  BOARD_VERSION,
  COORDINATOR_OFF,
  COORDINATOR_WAKE,
  editedSubject,
  findTask,
  goalChange,
  goalsRevision,
  movedInNote,
  movedOutNote,
  parseRequest,
  requestKind,
  taggedSubject,
  withNote,
} from './requests'
import type { Receipt, Request } from './requests'
import { TASK_TOOLS_OFF, hasTaskTools, settingsWithTaskTools } from './tasktools'

const PANE = 'project-board'
const TITLE = 'Board'
// Pane changes wait 3 s after the last one, then reach
// Claude as one note.
const DELTA_DEBOUNCE_MS = 3000
// The task folder is read every 5 s while the pane is open.
const TASK_POLL_MS = 5000
// PR status is read every 3 min while the PRs tab shows,
// and when the person presses Refresh.
const PR_REFRESH_MS = 180_000
// The board CLI's request folder is read every 3 s, as quick as a pane change
// reaches Claude; the CLI waits for the receipt.
const REQUEST_POLL_MS = 3000
// After the Turn on button sets the variable, the board reads the tools again:
// Claude Code 2.1.337 and later had them within 3 s (measured on 2.1.337 and
// 2.1.346); 2.1.332 loads them only at its next start.
const TASK_TOOLS_RECHECK_MS = 4000
// The presence file (board version, whether coordinator changes are on) is
// written at start and every minute; the CLI takes one 3 min old as stale.
const PRESENCE_MS = 60_000
// A request file, and a receipt file, is named by its id.
const REQUEST_FILE = /^[A-Za-z0-9_-]{1,80}\.json$/
// The tool `$.tool.register` adds, as the model and the hooks name it (a
// pattern: the generated tool types list it only once it is registered).
const NOTE_FINDING_TOOL = /^mcp__project-board__note_finding$/
const CLOSE_FINDING_TOOL = /^mcp__project-board__close_finding$/
const LOG_DECISION_TOOL = /^mcp__project-board__log_decision$/
const SEARCH_DECISIONS_TOOL = /^mcp__project-board__search_decisions$/
const SEARCH_FINDINGS_TOOL = /^mcp__project-board__search_findings$/
const ADD_GOAL_TOOL = /^mcp__project-board__add_goal$/

// The optional timings (option `timings`, off by default): sums per label,
// written once a minute with the presence file while the option is on.
let timingsOn = false
let timings: Timings = {}
let timingsSince = ''
let isTimingsChanged = false

const clockNow = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now())

function noteTiming(label: TimingLabel, ms: number, size = 0): void {
  if (!timingsOn) return
  timings = addTiming(timings, label, ms, size)
  isTimingsChanged = true
}

// Runs `work`; while the option is on, adds to `label` how long it took and,
// with `sizeOf`, how big its result was.
async function timed<T>(label: TimingLabel, work: () => Promise<T>, sizeOf?: (result: T) => number): Promise<T> {
  if (!timingsOn) return work()
  const start = clockNow()
  let size = 0
  try {
    const result = await work()
    size = sizeOf?.(result) ?? 0
    return result
  } finally {
    noteTiming(label, clockNow() - start, size)
  }
}

// A shape tag changes with every change of the value's form, so a value stored
// by an earlier load is declined, never read in the new form.
const boardAtom = atom({ plugin: 'project-board', key: 'board' } as const, EMPTY_BOARD, { shape: 'board-10' })
const tasksAtom = atom({ plugin: 'project-board', key: 'tasks' } as const, [] as TaskRow[], { shape: 'tasks-1' })
const viewAtom = atom({ plugin: 'project-board', key: 'view' } as const, INITIAL_VIEW, { shape: 'view-6' })
const peersAtom = atom({ plugin: 'project-board', key: 'peers' } as const, [] as Peer[], { shape: 'peers-1' })
const planTextAtom = atom({ plugin: 'project-board', key: 'planText' } as const, null as PlanText | null, { shape: 'plan-text-1' })
const agentRowsAtom = atom({ plugin: 'project-board', key: 'agentRows' } as const, {} as Record<string, string>, { shape: 'agent-rows-1' })
const agentDetailAtom = atom({ plugin: 'project-board', key: 'agentDetail' } as const, null as AgentDetail | null, { shape: 'agent-detail-1' })
const projectLogAtom = atom({ plugin: 'project-board', key: 'projectLog' } as const, null as ProjectLog | null, { shape: 'project-log-1' })
const paneWantedAtom = atom({ plugin: 'project-board', key: 'paneWanted' } as const, false, { shape: 'pane-wanted-1' })
const turnStateAtom = atom({ plugin: 'project-board', key: 'turnState' } as const, 'unknown' as TurnState, { shape: 'turn-state-1' })
const NO_TASK_TOOLS_READ: TaskTools = { state: 'unknown', path: '', reason: '' }
const taskToolsAtom = atom({ plugin: 'project-board', key: 'taskTools' } as const, NO_TASK_TOOLS_READ, { shape: 'task-tools-1' })
const rowsSeenAtom = atom({ plugin: 'project-board', key: 'rowsSeen' } as const, null as string | null, { shape: 'rows-seen-1' })
const pendingAtom = atom({ plugin: 'project-board', key: 'pending' } as const, [] as PendingChange[], {
  shape: 'pending-1',
})

// Module values start over at a reload. Drafts are what the person typed in a
// field and has not submitted: kept here, not in $.state, so typing redraws
// nothing; a reload may lose them.
const drafts = new Map<string, string>()
let flushTimer: Timer | undefined
let folderSeen = ''
// Board file writes run one at a time, each writing what the atom holds then,
// so a slower write can never put an older board over a newer one.
let boardWrites: Promise<void> = Promise.resolve()
// What goes to Claude runs one at a time too: a timer's flush and a turn's
// check never both send the definition.
let sending: Promise<void> = Promise.resolve()
// Reads of the conversation's rows run one at a time: two at once would log a
// message twice.
let scanning: Promise<boolean> = Promise.resolve(false)
// Reads of the subagents' conversations run one at a time too, apart from the
// turn: the first one of a session can read many agents.
let following: Promise<void> = Promise.resolve()
// False when the board file holds something this version does not read: the
// mod then never writes over it.
let canWrite = true
// The line a Codex review starts with (the `codex_marker` option).
let codexMarker = DEFAULT_CODEX_MARKER
// How many of the newest decisions the definition gives in full (the
// `decisions_in_full` option); the earlier ones go by id and first words.
let decisionsInFull = DECISIONS_IN_FULL
// One PR read pass at a time; a pass asked for while one runs is skipped.
let isReadingPrs = false
// Whether this board applies the board CLI's requests (the
// `coordinator_changes` option); off, each request gets a refusal receipt.
let coordinatorChanges = false
// One pass over the request folder at a time.
let isReadingRequests = false

type TaskFields = { subject?: string; description?: string; status?: TaskStatus | 'deleted'; owner?: string }

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

// Where this session's files are. The board file sits beside the engine's own
// plugin data, so every account that shares `plugins` shares it.
async function where($: EngineInterface) {
  const home = (await $.env.get('HOME')) ?? ''
  const configDir = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${home}/.claude`
  const sessionId: string = await $.session.id()
  return {
    sessionId,
    home,
    boardFile: `${configDir}/plugins/data/project-board/${sessionId}.json`,
    tasksDir: `${configDir}/tasks/${sessionId}`,
    settingsFile: `${configDir}/settings.json`,
    plansDir: `${configDir}/plans`,
  }
}

function oneAtATime(work: () => Promise<void>): Promise<void> {
  const next = sending.then(work)
  sending = next.catch(() => undefined)
  return next
}

async function showNotice($: EngineInterface, notice: string): Promise<void> {
  const view = await read($, viewAtom)
  if (view.notice !== notice) await update($, viewAtom, v => ({ ...v, notice }))
}

// The board file is the truth; the atom is what the pane draws and the hooks
// change. Read once per load.
async function loadBoard($: EngineInterface): Promise<void> {
  const { sessionId, boardFile } = await where($)
  let stored: BoardFile | null = null
  canWrite = true
  if (await $.fs.exists(boardFile)) {
    stored = parseBoard(String(await $.fs.read(boardFile)), sessionId)
    if (stored === null) {
      canWrite = false
      const warning = `Board changes are not saved: the board file is not a board this version reads, and it is left as it is: ${boardFile}`
      await update($, viewAtom, v => ({ ...v, warning }))
    }
  }
  if (canWrite && (await read($, viewAtom)).warning !== '') {
    await update($, viewAtom, v => ({ ...v, warning: '' }))
  }
  const held = await read($, boardAtom)
  const board = stored ?? (held.sessionId === sessionId ? held : { ...EMPTY_BOARD, sessionId })
  await update($, boardAtom, () => board)
}

// Every change of the board goes through here: the atom, then the file.
async function changeBoard($: EngineInterface, change: (board: BoardFile) => BoardFile): Promise<BoardFile> {
  const updatedAt = new Date(await $.clock.now()).toISOString()
  const board = await update($, boardAtom, b => ({ ...change(b), updatedAt }))
  if (canWrite) {
    const writing = boardWrites.then(() => writeBoardFile($))
    boardWrites = writing.catch(() => undefined)
    await writing
  }
  return board
}

async function writeBoardFile($: EngineInterface): Promise<void> {
  const { boardFile } = await where($)
  const board = await read($, boardAtom)
  const text = `${JSON.stringify(board, null, 2)}\n`
  await timed('board.write', () => $.fs.write(boardFile, text), () => text.length)
}

// Reads the task folder again when a file in it changed (or when forced) and
// writes the atom only when the rows differ, so an idle poll redraws nothing.
async function refreshTasks($: EngineInterface, force: boolean): Promise<void> {
  const { tasksDir } = await where($)
  const entries = (await $.fs.exists(tasksDir)) ? await $.fs.list(tasksDir) : []
  const signature = folderSignature(entries)
  if (!force && signature === folderSeen) return
  const rows: TaskRow[] = []
  let isWhole = true
  for (const entry of entries) {
    if (entry.kind !== 'file' || !isTaskFileName(entry.name)) continue
    let text: string
    try {
      text = String(await $.fs.read(`${tasksDir}/${entry.name}`))
    } catch {
      // Gone between the listing and the read, or not readable now: read the
      // folder again at the next poll rather than calling the task deleted.
      isWhole = false
      continue
    }
    const row = parseTaskFile(text)
    if (row) rows.push(row)
  }
  folderSeen = isWhole ? signature : ''
  rows.sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id))
  if (!sameRows(await read($, tasksAtom), rows)) await update($, tasksAtom, () => rows)
  await closeFindingsOfDoneTasks($, rows)
}

// A finding made a task closes as fixed when its task is completed (decision
// d20), whoever completed it: Claude, a subagent or the person. The board is
// written only when one closes.
async function closeFindingsOfDoneTasks($: EngineInterface, rows: readonly TaskRow[]): Promise<void> {
  const held = (await read($, boardAtom)).findings
  if (!held.some(f => f.status === 'tasked')) return
  const at = new Date(await $.clock.now()).toISOString()
  if (closedByTasks(held, rows, at).closed.length === 0) return
  let closed: Finding[] = []
  await changeBoard($, b => {
    const done = closedByTasks(b.findings, rows, at)
    closed = done.closed
    return { ...b, findings: done.findings }
  })
  for (const f of closed) tellPerson($, `Bug ${f.id} closed as fixed: ${f.closeNote}.`)
}

// A short note to the person over the transcript. It is only a courtesy: the
// Bugs tab holds the record, so a surface that cannot show it loses nothing.
function tellPerson($: EngineInterface, text: string): void {
  try {
    $.ui.toast(text)
  } catch {
    // swallow-ok: the Bugs tab shows the same close
  }
}

async function pollTasks($: EngineInterface): Promise<void> {
  try {
    const panes = await $.ui.panes()
    if (!panes.some(pane => pane.id === PANE && pane.isPlaced)) return
    await refreshTasks($, false)
  } catch (error) {
    await showNotice($, `Reading the tasks failed: ${errorText(error)}`)
  }
}

// Whether the row that carried the definition is still in the conversation:
// `after` answers deny for a row a compaction dropped (and for none at all).
// Every note the board adds to the conversation goes through here, so the
// timings count its size by kind.
async function appendNote($: EngineInterface, label: TimingLabel, text: string): Promise<{ uuid?: string; deny?: string }> {
  const sent = (await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })) as { uuid?: string; deny?: string }
  if (sent.deny === undefined) noteTiming(label, 0, text.length)
  return sent
}

async function definitionIsLive($: EngineInterface, board: BoardFile): Promise<boolean> {
  if (board.definitionRow === null) return false
  // Measured 2026-12-01: 13 ms for 503 rows, so it runs at every main turn.
  const rows = await $.session.messages({ after: board.definitionRow })
  return Array.isArray(rows)
}

// Reads the rows added since the last read and logs the messages they hold.
// The first read takes the newest the engine gives (its own cap); what it finds
// is history from before the board ran, logged as handled so no old send shows
// as waiting. A read whose anchor is gone (a compaction, a rewind) starts again
// there. True when the anchor was gone: what Claude was told may be gone too.
function scanRows($: EngineInterface): Promise<boolean> {
  const next = scanning.then(() => scanNow($))
  scanning = next.catch(() => false)
  return next
}

async function scanNow($: EngineInterface): Promise<boolean> {
  const seen = await read($, rowsSeenAtom)
  let rows = seen === null ? await $.session.messages({ last: 4096 }) : await $.session.messages({ after: seen })
  let wasDropped = false
  if (!Array.isArray(rows)) {
    wasDropped = true
    rows = await $.session.messages({ last: 4096 })
    if (!Array.isArray(rows)) return wasDropped
  }
  const newest = rows.at(-1)?.uuid
  if (newest !== undefined && newest !== seen) await update($, rowsSeenAtom, () => newest)
  const at = new Date(await $.clock.now()).toISOString()
  const held = await read($, boardAtom)
  const found = messagesFromRows(rows as RowLike[], new Set(held.messages.map(m => m.id)), at)
  const fresh = seen === null ? found.map(m => ({ ...m, isHandled: true })) : found
  if (fresh.length > 0) await changeBoard($, b => ({ ...b, messages: [...b.messages, ...fresh.filter(f => !b.messages.some(m => m.id === f.id))] }))
  const asked = decisionsFromRows(rows as RowLike[], at)
  if (asked.some(d => !held.decisions.some(x => x.sourceId === d.sourceId))) {
    await changeBoard($, b => ({ ...b, decisions: appendDecisions(b.decisions, asked) }))
  }
  const planPath = planFromRows(rows as RowLike[], (await where($)).plansDir)
  if (planPath !== null && held.plan?.by !== 'person' && held.plan?.path !== planPath) {
    await changeBoard($, b => (b.plan?.by === 'person' ? b : { ...b, plan: { path: planPath, by: 'plan-mode' } }))
    await loadPlan($)
  }
  // The subagents are read after the turn has started, never ahead of it.
  // Agents the first read finds are history: recorded from their calls, not
  // read (a lead session holds hundreds of MB of finished agents'
  // conversations); one the engine still lists as live is followed.
  const spawned = agentsFromRows(rows as RowLike[], '', at)
  run($, followAgents($, seen === null ? spawned.map(a => ({ ...a, isRead: true })) : spawned), 'Reading the subagents')
  const prs = prsFromRows(rows as RowLike[], new Set(held.prs.map(pr => pr.url)))
  if (prs.length > 0) {
    await changeBoard($, b => ({ ...b, prs: [...b.prs, ...prs.filter(n => !b.prs.some(pr => pr.url === n.url))] }))
    // gh runs after the turn has started, never ahead of it.
    run($, readPrs($, prs.map(pr => pr.url)), 'Reading the PRs')
  }
  return wasDropped
}

// `pins`: the pinned project decisions as read now, or null when the project
// log could not be read: then none are stated, and the next turn's pin check
// sends them, since nothing counts as told.
async function sendDefinition($: EngineInterface, board: BoardFile, pins: readonly PinRow[] | null = null): Promise<boolean> {
  const tasks = await read($, tasksAtom)
  const { repo } = await whereProject($)
  const now = new Set((pins ?? []).map(p => p.id))
  const unpinned = pins === null ? [] : parsePinsTold(board.pinsTold).filter(p => !now.has(p.id))
  const told = { now: new Date(await $.clock.now()).toISOString(), decisionsInFull }
  const sent = await appendNote($, 'note.definition', definitionText(board, tasks, pins ?? [], repo, unpinned, told))
  if (sent.deny !== undefined || sent.uuid === undefined) {
    await showNotice($, `Claude was not sent the board: ${sent.deny ?? 'the append answered no row id'}`)
    return false
  }
  const definitionRow = sent.uuid
  const pinsTold = pins === null ? '' : JSON.stringify(pins)
  await changeBoard($, b => ({ ...b, definitionRow, pinsTold, rulesTold: GOAL_RULES_VERSION }))
  return true
}

// Where this session's project log lives: one per repository, keyed by its git
// common folder (worktrees share it), else by the session's folder.
let projectWhere: { key: string; repo: string } | null = null

async function whereProject($: EngineInterface): Promise<{ key: string; repo: string }> {
  if (projectWhere !== null) return projectWhere
  let dir = await $.session.cwd()
  try {
    const ran = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
    if (ran.exitCode === 0 && ran.stdout.trim() !== '') dir = ran.stdout.trim()
  } catch {
    // Not a repository, or no git: the session's folder names the project.
  }
  projectWhere = { key: `decisions:${dir}`, repo: repoName(dir) }
  return projectWhere
}

// Reads the project log into the state the pane draws. A log a later board
// wrote is not read, and a failed read says why: neither counts as empty.
async function loadProjectLog($: EngineInterface): Promise<ProjectLog> {
  const { key, repo } = await whereProject($)
  let log: ProjectLog
  try {
    const held = await readVersioned($, key)
    const decisions = parseProjectLog(held.value)
    log =
      decisions === 'newer'
        ? { key, repo, decisions: [], error: 'The project log was written by a newer board: run /reload-plugins to read it.' }
        : { key, repo, decisions, error: '' }
  } catch (error) {
    log = { key, repo, decisions: [], error: `The project log could not be read: ${errorText(error)}` }
  }
  await update($, projectLogAtom, () => log)
  return log
}

// A store read with its version. Claude Code 2.1.332 has no versioned read
// (it answers the bare value) and no conditional write: there the project log
// is unavailable, never read as empty and never written over unchecked.
async function readVersioned($: EngineInterface, key: string): Promise<{ value: unknown; version: number }> {
  const read = asVersionedRead((await $.store.get(key, { isVersioned: true })) as unknown)
  if (read === null) throw new Error('it needs Claude Code 2.1.333 or later; restart this session to update')
  return read
}

// Submits a prompt that answers the person's press, as their turn where the
// running Claude Code takes `consent` (2.1.333 and later), else as the board's.
async function submitForPerson($: EngineInterface, text: string, consent: string): Promise<{ drop?: unknown }> {
  try {
    return (await $.prompt.submit({ text, consent })) as { drop?: unknown }
  } catch {
    return (await $.prompt.submit({ text })) as { drop?: unknown }
  }
}

// Changes the project log: read, change, and write only if no other session
// wrote since the read; else read again and redo the change. A log a later
// board wrote is left as it is.
async function changeProjectLog($: EngineInterface, change: (decisions: ProjectDecision[]) => ProjectDecision[]): Promise<ProjectDecision[]> {
  const { key, repo } = await whereProject($)
  for (;;) {
    const held = await readVersioned($, key)
    const decisions = parseProjectLog(held.value)
    if (decisions === 'newer') throw new Error('the project log was written by a newer board and is left as it is; run /reload-plugins')
    const next = change(decisions)
    const set = await $.store.set(key, projectEntry(held.value, repo, next), { ifVersion: held.version })
    if (set.isSet) {
      await update($, projectLogAtom, () => ({ key, repo, decisions: next, error: '' }))
      return next
    }
  }
}

// The pinned project decisions as read now; null when the log could not be read.
async function currentPins($: EngineInterface): Promise<PinRow[] | null> {
  const log = await loadProjectLog($)
  return log.error === '' ? pinRows(log.decisions) : null
}

// Tells Claude what changed in the pins since it was last told: pinned,
// changed, unpinned or withdrawn, wherever it happened.
async function sendPinChanges($: EngineInterface, pins: readonly PinRow[]): Promise<void> {
  const board = await read($, boardAtom)
  const { repo } = await whereProject($)
  const text = pinChangeText(repo, parsePinsTold(board.pinsTold), pins)
  if (text !== null) {
    const sent = await appendNote($, 'note.pins', text)
    if (sent.deny !== undefined) {
      await showNotice($, `Claude was not sent the pinned decisions: ${sent.deny}`)
      return
    }
  }
  const pinsTold = JSON.stringify(pins)
  if (pinsTold !== board.pinsTold) await changeBoard($, b => ({ ...b, pinsTold }))
}

// Sends what the person changed. Where Claude holds no live definition and the
// board has one, the definition goes first and the board's own changes, which
// it states, are not repeated.
function flushChanges($: EngineInterface): Promise<void> {
  flushTimer?.cancel()
  flushTimer = undefined
  return oneAtATime(() => flushNow($))
}

async function flushNow($: EngineInterface): Promise<void> {
  const changes = await read($, pendingAtom)
  if (changes.length === 0) return
  const board = await read($, boardAtom)
  let toSend = changes
  if (!isBoardEmpty(board) && !(await definitionIsLive($, board))) {
    if (!(await sendDefinition($, board))) return
    toSend = changes.filter(c => !c.key.startsWith('board:'))
  }
  if (toSend.length > 0) {
    const sent = await appendNote($, 'note.change', deltaText(toSend))
    if (sent.deny !== undefined) {
      await showNotice($, `Claude was not sent the board change: ${sent.deny}`)
      return
    }
  }
  await update($, pendingAtom, list => dropSent(list, changes))
}

function scheduleFlush($: EngineInterface): void {
  flushTimer?.cancel()
  flushTimer = $.clock.after(DELTA_DEBOUNCE_MS, () => {
    run($, flushChanges($), 'Sending the board change')
  })
}

async function queueChange($: EngineInterface, change: PendingChange): Promise<void> {
  await update($, pendingAtom, list => addChange(list, change))
  scheduleFlush($)
}

// At each main turn: changes still waiting go now; else the definition goes
// again when no row in the conversation carries it. A board with nothing the
// person set but what it tracks (whom the session waits on, open findings)
// sends it only once the rows read before were gone, as after a compaction.
function syncAtTurnStart($: EngineInterface, wereRowsDropped: boolean): Promise<void> {
  flushTimer?.cancel()
  flushTimer = undefined
  return oneAtATime(() => syncNow($, wereRowsDropped))
}

async function syncNow($: EngineInterface, wereRowsDropped: boolean): Promise<void> {
  if (!(await read($, boardAtom)).isToolsNoteSent) {
    const sent = await appendNote($, 'note.tools', TOOLS_NOTE)
    if (sent.deny === undefined) await changeBoard($, b => ({ ...b, isToolsNoteSent: true }))
  }
  if ((await read($, pendingAtom)).length > 0) {
    await flushNow($)
    return
  }
  const pins = await currentPins($)
  const board = await read($, boardAtom)
  const hasPins = pins !== null && pins.length > 0
  const at = new Date(await $.clock.now()).toISOString()
  const needsDefinition = !isBoardEmpty(board) || hasPins || parsePinsTold(board.pinsTold).length > 0 || (hasTracked(board, at) && (wereRowsDropped || board.definitionRow !== null))
  // A session told the rules of an earlier version is told these at once, not after its next compaction.
  if (needsDefinition && (isRuleTellingOld(board) || !(await definitionIsLive($, board)))) {
    await sendDefinition($, board, pins)
    return
  }
  // A failed read sends nothing: it is no proof that pins were withdrawn.
  if (pins !== null) await sendPinChanges($, pins)
}

// The answer of a task call the pane made: true when it went through; a
// refusal or failure is shown at the top of the pane.
async function settled($: EngineInterface, ran: { deny?: string; isError?: boolean; text?: string }, what: string): Promise<boolean> {
  const failure = ran.deny !== undefined ? `refused: ${ran.deny}` : ran.isError === true ? `failed: ${ran.text ?? ''}` : ''
  await showNotice($, failure === '' ? '' : `${what} ${failure}`)
  return failure === ''
}

async function addTask($: EngineInterface, subject: string): Promise<void> {
  if (subject.trim() === '') return
  // While a goal is open, a task the person adds with no tag is the primary goal's.
  const text = paneSubject(subject, (await read($, boardAtom)).goals, 'primary')
  if (await isTaskToolsOff($)) {
    await showNotice($, TASK_TOOLS_OFF)
    return
  }
  const ran = await $.tool.call({ tool: 'TaskCreate', subject: text, description: '' })
  if (!(await settled($, ran, 'Adding the task'))) return
  drafts.delete('add-task')
  const id = (ran.result as { task?: { id?: string } } | undefined)?.task?.id ?? '?'
  await refreshTasks($, true)
  await queueChange($, { key: `task:${id}:new`, text: `added task #${id}: ${quote(text)}` })
}

async function editTask(
  $: EngineInterface,
  id: string,
  fields: TaskFields,
  change: PendingChange,
  draftKey: string | null,
): Promise<boolean> {
  const ran = await $.tool.call({ tool: 'TaskUpdate', taskId: id, ...fields })
  if (!(await settled($, ran, `Task #${id}`))) return false
  if (draftKey !== null) drafts.delete(draftKey)
  await refreshTasks($, true)
  await queueChange($, change)
  return true
}

async function setSubject($: EngineInterface, id: string, subject: string): Promise<void> {
  const text = subject.trim()
  if (text === '') {
    await showNotice($, 'A task needs a title.')
    return
  }
  await editTask($, id, { subject: text }, { key: `task:${id}:subject`, text: `task #${id} renamed to ${quote(text)}` }, `subject-${id}`)
}

async function setDescription($: EngineInterface, id: string, description: string): Promise<void> {
  const text = description.trim()
  const change = { key: `task:${id}:description`, text: text === '' ? `task #${id} description cleared` : `task #${id} description now:\n${text}` }
  await editTask($, id, { description }, change, `desc-${id}`)
}

async function setStatus($: EngineInterface, id: string, status: TaskStatus): Promise<void> {
  const change = { key: `task:${id}:status`, text: `task #${id} set to ${STATUS_LABEL[status].toLowerCase()}` }
  await editTask($, id, { status }, change, null)
}

async function deleteTask($: EngineInterface, id: string): Promise<void> {
  const task = (await read($, tasksAtom)).find(t => t.id === id)
  const change = { key: `task:${id}:deleted`, text: `deleted task #${id}${task ? ` (${quote(task.subject)})` : ''}` }
  await update($, viewAtom, v => ({ ...v, taskId: null, confirmDelete: null }))
  if (!(await editTask($, id, { status: 'deleted' }, change, null))) return
  await changeBoard($, b => ({ ...b, order: b.order.filter(one => one !== id) }))
}

async function reorderTask($: EngineInterface, id: string, how: Move): Promise<void> {
  const tasks = await read($, tasksAtom)
  const board = await changeBoard($, b => ({ ...b, order: moveTask(tasks, b.order, id, how) }))
  await queueChange($, { key: 'board:order', text: `task order now (top first): ${openOrder(tasks, board.order).join(', ')}` })
}

async function setName($: EngineInterface, name: string): Promise<void> {
  const text = name.trim()
  await changeBoard($, b => ({ ...b, name: text }))
  drafts.delete('name')
  await queueChange($, { key: 'board:name', text: text === '' ? 'session name cleared' : `session name set to ${quote(text)}` })
  if (text === '') return
  try {
    await $.command.run({ command: 'rename', args: text })
  } catch (error) {
    await showNotice($, `Renaming the session failed: ${errorText(error)}`)
  }
}

async function setBackground($: EngineInterface, background: string): Promise<void> {
  const text = background.trim()
  await changeBoard($, b => ({ ...b, background: text }))
  drafts.delete('background')
  await queueChange($, { key: 'board:background', text: text === '' ? 'background cleared' : `background set to: ${quote(text)}` })
}

// Goal changes coalesce into one line that states the goals as they are now.
async function changeGoals($: EngineInterface, change: (board: BoardFile) => BoardFile): Promise<void> {
  const board = await changeBoard($, change)
  const list = board.goals.map(g => `[${g.isDone ? 'x' : ' '}] ${g.id}: ${g.text}`).join('; ')
  await queueChange($, { key: 'board:goals', text: board.goals.length === 0 ? 'all goals removed' : `goals now: ${list}` })
}

async function addGoal($: EngineInterface, text: string): Promise<void> {
  const goal = text.trim()
  if (goal === '') return
  drafts.delete('add-goal')
  await changeGoals($, b => ({ ...b, goals: [...b.goals, { id: newGoalId(b.goals), text: goal, isDone: false }] }))
}

async function setGoalText($: EngineInterface, id: string, text: string): Promise<void> {
  const goal = text.trim()
  if (goal === '') {
    await showNotice($, 'A goal needs words; Delete removes it.')
    return
  }
  drafts.delete(`goal-text-${id}`)
  await changeGoals($, b => ({ ...b, goals: b.goals.map(g => (g.id === id ? { ...g, text: goal } : g)) }))
}

async function toggleGoal($: EngineInterface, id: string): Promise<void> {
  await changeGoals($, b => ({ ...b, goals: b.goals.map(g => (g.id === id ? { ...g, isDone: !g.isDone } : g)) }))
}

async function reorderGoal($: EngineInterface, id: string, how: Move): Promise<void> {
  await changeGoals($, b => ({ ...b, goals: moveGoal(b.goals, id, how) }))
}

async function deleteGoal($: EngineInterface, id: string): Promise<void> {
  await update($, viewAtom, v => ({ ...v, goalId: null }))
  await changeGoals($, b => ({ ...b, goals: b.goals.filter(g => g.id !== id) }))
}

// One PR as `gh pr view` gives it (run in the session's folder, so a bare
// number names a PR of the repository there), or why it could not be read.
async function viewPr($: EngineInterface, target: string, fields = PR_VIEW_FIELDS): Promise<{ json: unknown } | { error: string }> {
  try {
    const ran = await $.process.run(['gh', 'pr', 'view', target, '--json', fields])
    if (ran.exitCode !== 0) return { error: firstLine(ran.stderr.trim()) || `gh exited with ${ran.exitCode}` }
    return { json: JSON.parse(ran.stdout) as unknown }
  } catch (error) {
    return { error: errorText(error) }
  }
}

// Reads one PR into the board: the PR as read when this read saw it go from
// open to merged, else null.
async function readPr($: EngineInterface, url: string): Promise<PrEntry | null> {
  const viewed = await viewPr($, url)
  const checkedAt = new Date(await $.clock.now()).toISOString()
  let merged: PrEntry | null = null
  await changeBoard($, b => ({
    ...b,
    prs: b.prs.map(pr => {
      if (pr.url !== url) return pr
      if ('error' in viewed) return { ...pr, error: viewed.error, checkedAt }
      const read = applyPrView(pr, viewed.json, codexMarker, checkedAt)
      merged = pr.state === 'OPEN' && read.state === 'MERGED' ? read : null
      return read
    }),
  }))
  return merged
}

// Reads the PRs named, one after another; a pass asked for while one runs is
// left out (the running one reads them). PRs it saw merged get the merge note.
async function readPrs($: EngineInterface, urls: readonly string[]): Promise<void> {
  if (isReadingPrs) return
  isReadingPrs = true
  const merged: PrEntry[] = []
  try {
    for (const url of urls) {
      const pr = await readPr($, url)
      if (pr !== null) merged.push(pr)
    }
  } finally {
    isReadingPrs = false
  }
  if (merged.length > 0) await appendMergeNote($, merged)
}

// A merge the board saw by reading a PR it tracks (merged on GitHub, or by a
// command that named it by a variable): the note waits for the main loop's
// next model call, at the latest the next turn. The merge may be old (the
// first read after a reload finds every one since), so it lists only the
// tasks that name a PR.
async function appendMergeNote($: EngineInterface, prs: readonly { number: number; title: string }[]): Promise<void> {
  const text = await mergeNoteNow($, prs, false)
  if (text === null) return
  const sent = await appendNote($, 'note.merge', text)
  if (sent.deny !== undefined) await showNotice($, `The board's merge note was refused: ${sent.deny}`)
}

async function mergeNoteNow($: EngineInterface, prs: readonly { number: number; title: string }[], orInProgress: boolean): Promise<string | null> {
  await refreshTasks($, true)
  return mergeNote(prs, await read($, tasksAtom), (await read($, boardAtom)).order, orInProgress)
}

// The note after a main-loop command with `gh pr merge` (mergeTargets): the
// PRs it named that `gh` says were merged since the command started. Tracked
// ones turn merged on the board, so no later read notes them again. A merge
// named by a variable is found by reading the board's open PRs, in the
// background (readPrs notes it). Null when there is nothing to note; it never
// throws, as the command has run.
async function mergeNoteAfter($: EngineInterface, merge: { targets: readonly string[]; isUnresolved: boolean }, startedAt: number): Promise<string | null> {
  try {
    const merged: { url: string; number: number; title: string }[] = []
    for (const target of merge.targets) {
      const viewed = await viewPr($, target, MERGE_VIEW_FIELDS)
      const pr = 'error' in viewed ? null : mergedSince(viewed.json, startedAt)
      if (pr !== null && !merged.some(m => m.url === pr.url)) merged.push(pr)
    }
    if (merged.length > 0) {
      await changeBoard($, b => ({ ...b, prs: b.prs.map(pr => (merged.some(m => m.url === pr.url) ? { ...pr, state: 'MERGED' } : pr)) }))
    }
    if (merge.isUnresolved) run($, readPrs($, openPrUrls(await read($, boardAtom))), 'Reading the PRs')
    return merged.length > 0 ? await mergeNoteNow($, merged, true) : null
  } catch (error) {
    await showNotice($, `Reading the merged PRs failed: ${errorText(error)}`).catch(() => undefined)
    return null
  }
}

const openPrUrls = (board: BoardFile): string[] => board.prs.filter(isOpenPr).map(pr => pr.url)

async function readShownPrs($: EngineInterface): Promise<void> {
  try {
    const view = await read($, viewAtom)
    const panes = await $.ui.panes()
    if (view.tab !== 'prs' || !panes.some(pane => pane.id === PANE && pane.isPlaced)) return
    await readPrs($, openPrUrls(await read($, boardAtom)))
  } catch (error) {
    await showNotice($, `Reading the PRs failed: ${errorText(error)}`)
  }
}

async function addPr($: EngineInterface, text: string): Promise<void> {
  const target = prTarget(text)
  if (target === null) {
    await showNotice($, `Not a PR: ${quote(text.trim())}. Give its URL, owner/repo#12 or its number.`)
    return
  }
  const viewed = await viewPr($, target)
  if ('error' in viewed) {
    await showNotice($, `PR ${target} could not be read: ${viewed.error}`)
    return
  }
  const checkedAt = new Date(await $.clock.now()).toISOString()
  const pr: PrEntry = applyPrView(newPr(target, '', 0), viewed.json, codexMarker, checkedAt)
  drafts.delete('add-pr')
  if ((await read($, boardAtom)).prs.some(x => x.url === pr.url)) {
    await showNotice($, `PR ${pr.url} is on the board already.`)
    return
  }
  await changeBoard($, b => ({ ...b, prs: [...b.prs, pr] }))
  await showNotice($, '')
  await queueChange($, { key: `pr:${pr.url}`, text: `the person added PR ${pr.url} (${quote(pr.title)}) to the board` })
}

async function removePr($: EngineInterface, url: string): Promise<void> {
  await update($, viewAtom, v => ({ ...v, prUrl: null }))
  await changeBoard($, b => ({ ...b, prs: b.prs.filter(pr => pr.url !== url) }))
  await queueChange($, { key: `pr:${url}`, text: `the person stopped tracking PR ${url} on the board` })
}

async function changeFinding($: EngineInterface, id: string, change: (f: Finding) => Finding): Promise<Finding | undefined> {
  const board = await changeBoard($, b => ({ ...b, findings: b.findings.map(f => (f.id === id ? change(f) : f)) }))
  return board.findings.find(f => f.id === id)
}

async function addFinding($: EngineInterface, title: string, by: Finding['by'], fields: Partial<Finding> = {}): Promise<Finding> {
  const at = new Date(await $.clock.now()).toISOString()
  const board = await changeBoard($, b => {
    const f: Finding = { id: newFindingId(b.findings), title, detail: '', location: '', severity: 'medium', status: 'open', taskId: null, by, at, closedBy: '', closeNote: '', closedAt: '', ...fields }
    return { ...b, findings: [...b.findings, f] }
  })
  return board.findings.at(-1) as Finding
}

async function addFindingFromPane($: EngineInterface, text: string): Promise<void> {
  const title = text.trim()
  if (title === '') return
  drafts.delete('add-finding')
  const f = await addFinding($, title, 'person')
  await queueChange($, { key: `finding:${f.id}:new`, text: `the person noted finding ${f.id} (${f.severity}): ${quote(f.title)}` })
}

async function setFinding($: EngineInterface, id: string, field: 'title' | 'detail' | 'location' | 'severity', value: string): Promise<void> {
  const text = value.trim()
  if (field === 'title' && text === '') {
    await showNotice($, 'A finding needs a title; Dismiss takes it off the list.')
    return
  }
  if (field === 'severity' && !isSeverity(text)) return
  drafts.delete(`finding-${field}-${id}`)
  await changeFinding($, id, f => ({ ...f, [field]: text }))
  await queueChange($, { key: `finding:${id}:${field}`, text: `the person set finding ${id} ${field === 'location' ? 'place' : field} to ${quote(text)}` })
}

async function findingToTask($: EngineInterface, id: string): Promise<void> {
  const f = (await read($, boardAtom)).findings.find(x => x.id === id)
  if (!f || f.status !== 'open') return
  const task = findingTask(f)
  // A finding is work outside the goals: while a goal is open, its task is filed under [no-goal].
  const subject = paneSubject(task.subject, (await read($, boardAtom)).goals, 'no-goal')
  if (await isTaskToolsOff($)) {
    await showNotice($, TASK_TOOLS_OFF)
    return
  }
  const ran = await $.tool.call({ tool: 'TaskCreate', subject, description: task.description })
  if (!(await settled($, ran, 'Making the task'))) return
  const taskId = (ran.result as { task?: { id?: string } } | undefined)?.task?.id ?? null
  await changeFinding($, id, x => ({ ...x, status: 'tasked', taskId }))
  await refreshTasks($, true)
  await queueChange($, { key: `finding:${id}:status`, text: `the person made finding ${id} task #${taskId ?? '?'}: ${quote(f.title)}` })
}

async function toggleFinding($: EngineInterface, id: string): Promise<void> {
  const at = new Date(await $.clock.now()).toISOString()
  const f = await changeFinding($, id, x => (x.status === 'open' ? closedFinding(x, 'not_a_bug', '', 'person', at) : reopenedFinding(x)))
  if (!f) return
  const text = f.status === 'open' ? `the person reopened finding ${id}: ${quote(f.title)}` : `the person dismissed finding ${id}: ${quote(f.title)}`
  await queueChange($, { key: `finding:${id}:status`, text })
}

// Set once a wake is submitted, until the next main-loop turn starts: presses
// made before that turn starts ride along with it.
let isWakePending = false

// A decision change in the pane reaches Claude at once: its note goes now, and
// an idle session starts a turn to read it. A running turn reads the note at
// its next step, so it starts none.
async function decisionChanged($: EngineInterface, id: string, change: PendingChange): Promise<void> {
  await queueChange($, change)
  await flushChanges($)
  await wakeIfIdle($, id)
}

async function wakeIfIdle($: EngineInterface, id: string): Promise<void> {
  if ((await read($, turnStateAtom)) !== 'idle' || isWakePending) return
  isWakePending = true
  try {
    const submitted = await submitForPerson(
      $,
      `Decision ${id} changed on the board (the board note says how). Say in a line or two what it changes for the work, then go on.`,
      'Pressed a decision button in the board pane',
    )
    if (submitted.drop !== undefined) isWakePending = false
  } catch (error) {
    isWakePending = false
    throw error
  }
}

async function changeDecision($: EngineInterface, id: string, change: (d: Decision) => Decision): Promise<Decision | undefined> {
  const board = await changeBoard($, b => ({ ...b, decisions: b.decisions.map(d => (d.id === id ? change(d) : d)) }))
  return board.decisions.find(d => d.id === id)
}

// A decided decision in a change note: the question cut to
// CHANGE_QUESTION_KEPT, the answer and the person's words whole (measured
// 2026-12-14: the questions were 258,743 of the 268,687 characters of the 326
// decided notes of 3 days); search_decisions with its id gives the rest.
const decidedText = (d: Decision): string => {
  const { text, isCut } = decisionBrief(d, { question: CHANGE_QUESTION_KEPT, answer: Infinity, words: Infinity }, true)
  return isCut ? `${text} (search_decisions with ${d.id} gives the question in full)` : text
}
// A decision in a note that changes nothing for the work (a confirm, a withdraw): its short form.
const shortDecisionText = (d: Decision): string => decisionBrief(d, BRIEF_KEPT, true).text

// The person writes a decision straight into the log.
async function addDecision($: EngineInterface, text: string): Promise<void> {
  const answer = text.trim()
  if (answer === '') return
  drafts.delete('add-decision')
  const at = new Date(await $.clock.now()).toISOString()
  const fresh = { sourceId: '', question: '', options: [], recommendation: '', status: 'decided' as const, answer, words: answer, by: 'person' as const, isConfirmed: true, at, decidedAt: at }
  const board = await changeBoard($, b => ({ ...b, decisions: appendDecisions(b.decisions, [fresh]) }))
  const d = board.decisions.at(-1) as Decision
  await decisionChanged($, d.id, { key: `decision:${d.id}`, text: `the person logged decision ${d.id}: ${quote(answer)}` })
}

// The person answers an open question: an option, or words of their own.
async function decide($: EngineInterface, id: string, answer: string, words: string): Promise<void> {
  const text = answer.trim()
  if (text === '') return
  drafts.delete(`decision-words-${id}`)
  const decidedAt = new Date(await $.clock.now()).toISOString()
  const d = await changeDecision($, id, x => ({ ...x, status: 'decided', answer: text, words: words.trim(), isConfirmed: true, decidedAt }))
  if (!d) return
  await update($, viewAtom, v => ({ ...v, decisionId: null }))
  await decisionChanged($, id, { key: `decision:${id}`, text: `the person decided ${id}: ${decidedText(d)}` })
}

// A confirm changes nothing for the work: Claude recorded the answer from the
// person's own words and acts on it already. Its note goes at once and starts
// no turn (measured 2026-12-07: each such turn read the session's whole
// context, about 250,000 tokens, to answer that nothing changed).
async function confirmDecision($: EngineInterface, id: string): Promise<void> {
  const d = await changeDecision($, id, x => ({ ...x, isConfirmed: true }))
  if (!d) return
  await queueChange($, { key: `decision:${id}`, text: `the person confirmed decision ${id}: ${shortDecisionText(d)}` })
  await flushChanges($)
}

// Decide again: back to an open question with the same options.
async function reopenDecision($: EngineInterface, id: string): Promise<void> {
  const d = await changeDecision($, id, x => ({ ...x, status: 'open', answer: '', words: '', decidedAt: '' }))
  if (d) await decisionChanged($, id, { key: `decision:${id}`, text: `the person reopened decision ${id}: ${quote(d.question !== '' ? d.question : d.id)}; it is open again` })
}

async function withdrawDecision($: EngineInterface, id: string): Promise<void> {
  await update($, viewAtom, v => ({ ...v, decisionId: null }))
  const d = await changeDecision($, id, x => ({ ...x, status: 'withdrawn' }))
  if (d) await decisionChanged($, id, { key: `decision:${id}`, text: `the person withdrew decision ${id}: ${shortDecisionText(d)}; it no longer stands` })
}

// Reads the plan file into the state the pane draws; a file that cannot be
// read shows why.
async function loadPlan($: EngineInterface): Promise<void> {
  const plan = (await read($, boardAtom)).plan
  if (plan === null) {
    await update($, planTextAtom, () => null)
    return
  }
  let text: PlanText
  try {
    const stat = await $.fs.stat(plan.path)
    text = { path: plan.path, text: String(await $.fs.read(plan.path)), mtimeMs: stat.mtimeMs, error: '' }
  } catch (error) {
    text = { path: plan.path, text: '', mtimeMs: 0, error: `The plan file could not be read: ${errorText(error)}` }
  }
  await update($, planTextAtom, () => text)
}

// Reads the plan again only when the file changed since the last read.
async function refreshPlan($: EngineInterface): Promise<void> {
  const plan = (await read($, boardAtom)).plan
  const held = await read($, planTextAtom)
  if (plan === null) return
  if (held !== null && held.path === plan.path && held.error === '') {
    const stat = await $.fs.stat(plan.path).catch(() => null)
    if (stat !== null && stat.mtimeMs === held.mtimeMs) return
  }
  await loadPlan($)
}

async function linkPlan($: EngineInterface, typed: string): Promise<void> {
  if (typed.trim() === '') return
  const path = expandHome(typed, (await where($)).home)
  const stat = await $.fs.stat(path).catch(() => null)
  if (stat === null || stat.kind !== 'file') {
    await showNotice($, `No file at ${path}.`)
    return
  }
  drafts.delete('plan-path')
  await changeBoard($, b => ({ ...b, plan: { path, by: 'person' } }))
  await loadPlan($)
  await showNotice($, '')
  await queueChange($, { key: 'board:plan', text: `the person linked the plan file ${path} on the board; read it for the steps` })
}

async function unlinkPlan($: EngineInterface): Promise<void> {
  const plan = (await read($, boardAtom)).plan
  if (plan === null) return
  await changeBoard($, b => ({ ...b, plan: null }))
  await update($, planTextAtom, () => null)
  await queueChange($, { key: 'board:plan', text: `the person unlinked the plan file ${plan.path} from the board` })
}

async function editPlan($: EngineInterface): Promise<void> {
  await loadPlan($)
  drafts.delete('plan-text')
  await update($, viewAtom, v => ({ ...v, isEditingPlan: true }))
}

// Writes the person's text over the plan file, unless the file changed since
// it was read for the editor: then nothing is written and the text stays in
// the field.
async function savePlan($: EngineInterface, text: string): Promise<void> {
  const plan = (await read($, boardAtom)).plan
  const held = await read($, planTextAtom)
  if (plan === null || held === null || held.path !== plan.path) return
  const stat = await $.fs.stat(plan.path).catch(() => null)
  if (stat === null || stat.mtimeMs !== held.mtimeMs) {
    await showNotice($, 'The plan file changed since you opened it, so your edit was not saved. Your text stays in the field: copy what you need, then Cancel and Edit to start from the new file.')
    return
  }
  await $.fs.write(plan.path, text)
  const after = await $.fs.stat(plan.path)
  await update($, planTextAtom, () => ({ path: plan.path, text, mtimeMs: after.mtimeMs, error: '' }))
  drafts.delete('plan-text')
  await update($, viewAtom, v => ({ ...v, isEditingPlan: false }))
  await showNotice($, '')
  const changed = lineChanges(held.text, text)
  await queueChange($, {
    key: 'plan:edit',
    text: `the person edited the plan ${plan.path} in the board pane (${changed.added} lines added, ${changed.removed} removed); read it again before you go on`,
  })
}

// The subagents: their Agent calls (`found`), the engine's live list, and each
// agent's own conversation, read after its last row read until it has stopped,
// for the PRs it opened and the agents it spawned. An agent that left the
// engine's list while it looked live has ended.
function followAgents($: EngineInterface, found: readonly AgentEntry[]): Promise<void> {
  const next = following.then(() => followNow($, found))
  following = next.catch(() => undefined)
  return next
}

async function followNow($: EngineInterface, found: readonly AgentEntry[]): Promise<void> {
  const at = new Date(await $.clock.now()).toISOString()
  let live: LiveAgent[] = []
  let isListed = false
  try {
    live = (await $.agent.list()) as unknown as LiveAgent[]
    isListed = true
  } catch {
    // No list here (a session not bound yet): the calls in the rows still count.
  }
  const listed = new Set(live.map(info => info.id))
  let board = await changeBoard($, b => {
    const agents = mergeAgents(mergeAgents(b.agents, found), live.map(info => fromLive(info, at)))
    if (!isListed) return { ...b, agents }
    return {
      ...b,
      agents: agents.map(a => {
        if (listed.has(a.id) && isLive(a.status)) return { ...a, isRead: false }
        return isLive(a.status) && !listed.has(a.id) ? { ...a, status: 'ended' } : a
      }),
    }
  })
  const anchors = { ...(await read($, agentRowsAtom)) }
  const known = new Set(board.prs.map(pr => pr.url))
  const prs: PrEntry[] = []
  const spawned: AgentEntry[] = []
  const done: string[] = []
  for (const agent of board.agents) {
    if (agent.isRead) continue
    const seen = anchors[agent.id]
    let rows = seen !== undefined ? await $.session.messages({ agentId: agent.id, after: seen }) : await $.session.messages({ agentId: agent.id, last: 4096 })
    if (!Array.isArray(rows) && seen !== undefined) rows = await $.session.messages({ agentId: agent.id, last: 4096 })
    if (Array.isArray(rows)) {
      const newest = rows.at(-1)?.uuid
      if (newest !== undefined) anchors[agent.id] = newest
      for (const pr of prsFromRows(rows as RowLike[], known, agent.id)) {
        known.add(pr.url)
        prs.push(pr)
      }
      spawned.push(...agentsFromRows(rows as RowLike[], agent.id, at))
    }
    // An agent that has stopped is read once more, then left; one whose
    // conversation cannot be read is left too.
    if (!isLive(agent.status)) done.push(agent.id)
  }
  await update($, agentRowsAtom, () => anchors)
  if (prs.length > 0 || spawned.length > 0 || done.length > 0) {
    board = await changeBoard($, b => ({
      ...b,
      agents: mergeAgents(b.agents, spawned).map(a => (done.includes(a.id) ? { ...a, isRead: true } : a)),
      prs: [...b.prs, ...prs.filter(pr => !b.prs.some(x => x.url === pr.url))],
    }))
  }
  if (prs.length > 0) await readPrs($, prs.map(pr => pr.url))
}

// The detail of one subagent: its goal and report, from the call that spawned
// it in the main conversation or in its parent agent's.
async function openAgent($: EngineInterface, id: string): Promise<void> {
  await update($, viewAtom, v => ({ ...v, agentId: id }))
  const agent = (await read($, boardAtom)).agents.find(a => a.id === id)
  if (!agent) return
  const rows = agent.parentId === '' ? await $.session.messages({ last: 4096 }) : await $.session.messages({ agentId: agent.parentId, last: 4096 })
  const detail = Array.isArray(rows) ? agentCall(rows as RowLike[], id) : { id, prompt: '', report: '', isFound: false }
  await update($, agentDetailAtom, () => detail)
}

// The person's words to a running subagent; Claude is told what they sent.
async function messageAgent($: EngineInterface, id: string, text: string): Promise<void> {
  const words = text.trim()
  const agent = (await read($, boardAtom)).agents.find(a => a.id === id)
  if (words === '' || !agent) return
  const sent = await $.session.send({ to: { agentId: id }, text: words })
  if (!sent.isDelivered) {
    await showNotice($, `The message to the subagent was not sent: ${sent.reason}`)
    return
  }
  drafts.delete(`agent-message-${id}`)
  await showNotice($, '')
  await queueChange($, { key: `agent:${id}:message`, text: `the person sent subagent ${quote(agent.description || id)} a message from the pane:\n${words}` })
}

const projectText = (d: ProjectDecision): string => (d.question !== '' ? `${quote(d.question)} → ${quote(d.answer)}` : quote(d.answer))

// A confirmed session decision goes to the project log: the project entry is
// written first, then the session's entry is marked as moved (kept, so its
// question is not logged again after a compaction).
async function moveToProject($: EngineInterface, id: string): Promise<void> {
  const board = await read($, boardAtom)
  const d = board.decisions.find(x => x.id === id)
  if (!d || !isStanding(d)) {
    await showNotice($, 'Only a decision you made or confirmed can go to the project log.')
    return
  }
  const from = board.name !== '' ? board.name : (await where($)).sessionId
  let pid = ''
  await changeProjectLog($, decisions => {
    pid = newProjectId(decisions)
    return [...decisions, fromSessionDecision(d, pid, from)]
  })
  await changeBoard($, b => ({ ...b, decisions: b.decisions.map(x => (x.id === id ? { ...x, movedTo: pid } : x)) }))
  await update($, viewAtom, v => ({ ...v, decisionId: null }))
  const { repo } = await whereProject($)
  await decisionChanged($, pid, { key: `project:${pid}`, text: `the person moved decision ${id} to the project log of ${repo} as ${pid} (not pinned): ${projectText(fromSessionDecision(d, pid, from))}` })
}

async function addProjectDecision($: EngineInterface, text: string): Promise<void> {
  const answer = text.trim()
  if (answer === '') return
  drafts.delete('add-project-decision')
  const at = new Date(await $.clock.now()).toISOString()
  const board = await read($, boardAtom)
  const from = board.name !== '' ? board.name : (await where($)).sessionId
  let pid = ''
  await changeProjectLog($, decisions => {
    pid = newProjectId(decisions)
    const entry: ProjectDecision = { id: pid, question: '', options: [], recommendation: '', answer, words: answer, by: 'person', status: 'decided', isPinned: false, fromSession: from, sourceId: '', at, decidedAt: at }
    return [...decisions, entry]
  })
  const { repo } = await whereProject($)
  await decisionChanged($, pid, { key: `project:${pid}`, text: `the person logged project decision ${pid} for ${repo} (not pinned): ${quote(answer)}` })
}

// Pin, unpin, withdraw or restore a project decision. A change to what is
// pinned goes to Claude as the pin note; any other as a board note.
async function changeProjectDecision($: EngineInterface, id: string, change: (d: ProjectDecision) => ProjectDecision, what: string): Promise<void> {
  const before = await read($, projectLogAtom)
  const wasPinned = before?.decisions.find(d => d.id === id)?.isPinned === true
  const decisions = await changeProjectLog($, ds => ds.map(d => (d.id === id ? change(d) : d)))
  const d = decisions.find(x => x.id === id)
  if (!d) return
  if (wasPinned || d.isPinned) {
    await sendPinChanges($, pinRows(decisions))
    await wakeIfIdle($, id)
    return
  }
  const { repo } = await whereProject($)
  await decisionChanged($, id, { key: `project:${id}`, text: `the person ${what} project decision ${id} of ${repo}: ${projectText(d)}` })
}

// A tab shows its list; the Messages tab reads what is new as it opens, and
// the PRs tab reads the open PRs. Each tab starts with its folds closed.
async function switchTab($: EngineInterface, tab: View['tab']): Promise<void> {
  await update($, viewAtom, v => ({ ...v, tab, taskId: null, goalId: null, messageId: null, composeTo: null, prUrl: null, findingId: null, decisionId: null, decisionPage: 0, isEditingPlan: false, agentId: null, agentPage: 0, projectDecisionId: null, projectPage: 0, showHandled: false, confirmDelete: null }))
  if (tab === 'messages') await refreshMessages($)
  if (tab === 'project') await refreshPlan($)
  if (tab === 'agents') await followAgents($, [])
  if (tab === 'decisions') await loadProjectLog($)
  if (tab === 'prs') {
    // A subagent may have opened one since the last turn started.
    await followAgents($, [])
    await readPrs($, openPrUrls(await read($, boardAtom)))
  }
}

// The Messages tab's lists: the rows since the last read, and the sessions
// ListAgents lists now.
async function refreshMessages($: EngineInterface): Promise<void> {
  await scanRows($)
  const ran = await $.tool.call({ tool: 'ListAgents' })
  if (!(await settled($, ran, 'Listing the sessions'))) return
  const peers = peersFromListing(ran.result)
  await update($, peersAtom, () => peers)
}

async function changeMessage($: EngineInterface, id: string, change: (entry: MessageEntry) => MessageEntry): Promise<void> {
  await changeBoard($, b => ({ ...b, messages: b.messages.map(m => (m.id === id ? change(m) : m)) }))
}

// Sends the person's words to another session and logs them; Claude is told
// what the person sent, in the next note.
async function sendFromPane($: EngineInterface, to: string, peer: string, text: string, draftKey: string): Promise<void> {
  const words = text.trim()
  if (words === '') return
  const sent = await $.session.send({ to, text: words })
  if (!sent.isDelivered) {
    await showNotice($, `The message to ${peer} was not sent: ${sent.reason}`)
    return
  }
  drafts.delete(draftKey)
  const now = await $.clock.now()
  const address = /^(uds|bridge):/.test(to) ? to : ''
  const entry: MessageEntry = { id: `pane-${now}`, dir: 'out', peer, address, text: clip(words), at: new Date(now).toISOString(), isHandled: false }
  await changeBoard($, b => ({ ...b, messages: [...b.messages, entry] }))
  await update($, viewAtom, v => ({ ...v, composeTo: null }))
  await showNotice($, '')
  await queueChange($, { key: `message:${entry.id}`, text: `the person sent ${peer} a message from the pane:\n${words}` })
}

async function replyTo($: EngineInterface, id: string, text: string): Promise<void> {
  const entry = (await read($, boardAtom)).messages.find(m => m.id === id)
  if (entry) await sendFromPane($, replyTarget(entry), entry.peer, text, `reply-${id}`)
}

// The person's own prompt: their instruction and where the message is, never
// the other session's words, which reach Claude only as that session's message.
async function askClaude($: EngineInterface, id: string): Promise<void> {
  const entry = (await read($, boardAtom)).messages.find(m => m.id === id)
  if (!entry) return
  const text = `Handle the message ${entry.peer} sent this session (the board saw it ${entry.at}); it is earlier in this conversation.`
  const submitted = await submitForPerson($, text, 'Pressed "Ask Claude to handle" in the board pane')
  if (submitted.drop !== undefined) {
    await showNotice($, `The prompt was not sent: ${String(submitted.drop)}`)
    return
  }
  await changeMessage($, id, m => ({ ...m, isHandled: true }))
}

// A pane handler runs after the drawing returned: a failure it does not catch
// reaches nobody, so each one ends here.
// Work left running in the background ends here too. Its notice can fail as
// well (the module was unloaded meanwhile): that failure has nowhere to go.
function run($: EngineInterface, work: Promise<unknown>, what: string): void {
  void work.catch((error: unknown) => showNotice($, `${what} failed: ${errorText(error)}`).catch(() => undefined))
}

// What the board answers Claude's TaskUpdate that renames an open task to a
// subject with no goal tag, or starts a task outside the primary and the
// secondary goal (`refusal`), and the reminder that goes with the start of a
// secondary task (`note`); null for each lets it run with nothing added. The
// task folder is read first: a task made or renamed a moment ago is judged by
// its subject of now.
async function goalVerdict(
  $: EngineInterface,
  input: { taskId?: unknown; subject?: unknown; status?: unknown },
): Promise<{ refusal: string | null; note: string | null }> {
  const passes = { refusal: null, note: null }
  const { goals } = await read($, boardAtom)
  if (!primaryGoal(goals)) return passes
  if (typeof input.subject !== 'string' && input.status !== 'in_progress') return passes
  await refreshTasks($, false)
  const tasks = await read($, tasksAtom)
  const refusal = updateRefusal(goals, tasks, input)
  return refusal !== null ? { refusal, note: null } : { refusal: null, note: secondaryStartNote(goals, tasks, input) }
}

async function refreshAfterTaskTool($: EngineInterface): Promise<void> {
  try {
    await refreshTasks($, true)
  } catch (error) {
    await showNotice($, `Reading the tasks failed: ${errorText(error)}`)
  }
}

let isCommandRegistered = false
// The tools registered in this load, by name: each one tried on its own.
const registeredTools = new Set<string>()
let isBoardStarted = false
// What the main loop is doing (turnStateAtom) comes from its turns: busy from a
// main-loop turn's start to its end, idle after it and at the process's start
// (the prompt waits); 'unknown' only before the process's start was noted. `session.state` would say more, but Claude Code 2.1.332 does not know
// that event and refuses to load a module that hooks it.
let idleTimer: Timer | undefined
// The idle wait before a nudge (the `idle_nudge_minutes` option); 0 turns it off.
let idleNudgeMinutes = 0

// Starts the wait while the main loop is idle; in any other state it stops.
async function armIdleNudge($: EngineInterface): Promise<void> {
  const state = await read($, turnStateAtom)
  idleTimer?.cancel()
  idleTimer = undefined
  if (idleNudgeMinutes <= 0 || state !== 'idle') return
  idleTimer = $.clock.after(idleNudgeMinutes * 60_000, () => run($, nudgeIfIdle($), 'Nudging the idle session'))
}

// A main-loop turn started: busy until it ends, and the wait stops.
async function turnStarted($: EngineInterface): Promise<void> {
  idleTimer?.cancel()
  idleTimer = undefined
  // The turn a wake asked for has started: the next change may wake again.
  isWakePending = false
  await update($, turnStateAtom, () => 'busy')
}

// Set at a process start, until the board has looked at what the process
// before left behind (startBoard).
let isNewProcess = false

// A session.start of a new process: its state holds no turn state yet (a
// reload keeps the state, and the first pass here or a turn wrote it). The main
// loop waits at the prompt, so it is idle; a prompt given at launch starts its
// turn next.
async function noteProcessStart($: EngineInterface): Promise<void> {
  if ((await read($, turnStateAtom)) !== 'unknown') return
  isNewProcess = true
  await update($, turnStateAtom, () => 'idle')
}

// The process before ended (a quota switch or a restart) and took the subagents
// it ran with it: the ones the board saw at work that this process does not
// list at work are told to Claude and marked ended. The once-per-set nudge
// memory starts over. A list that cannot be read is no proof they are gone.
async function restarted($: EngineInterface): Promise<void> {
  let listed: LiveAgent[] | null = null
  try {
    listed = (await $.agent.list()) as unknown as LiveAgent[]
  } catch {
    listed = null
  }
  const working = new Set((listed ?? []).filter(agent => isWorking(agent.status ?? '')).map(agent => agent.id))
  const lost = listed === null ? [] : (await read($, boardAtom)).agents.filter(agent => isWorking(agent.status) && !working.has(agent.id))
  const lostIds = new Set(lost.map(agent => agent.id))
  await changeBoard($, b => ({ ...b, nudgedFor: '', agents: b.agents.map(agent => (lostIds.has(agent.id) ? { ...agent, status: 'ended' } : agent)) }))
  if (lost.length === 0) return
  const sent = await appendNote($, 'note.agents', lostAgentsText(lost))
  if (sent.deny !== undefined) await showNotice($, `Claude was not told which subagents the restart ended: ${sent.deny}`)
}

async function turnEnded($: EngineInterface): Promise<void> {
  await update($, turnStateAtom, () => 'idle')
  await armIdleNudge($)
}

// A main loop idle with open tasks and no subagent at work is told to go on,
// once for each set of open tasks: one that stays blocked is not asked again.
// A subagent at work holds the nudge for another wait.
async function nudgeIfIdle($: EngineInterface): Promise<void> {
  if ((await read($, turnStateAtom)) !== 'idle') return
  const agents = (await $.agent.list()) as unknown as LiveAgent[]
  if (agents.some(agent => isWorking(agent.status ?? ''))) return armIdleNudge($)
  await refreshTasks($, true)
  const tasks = await read($, tasksAtom)
  const signature = openTasksSignature(tasks)
  const board = await read($, boardAtom)
  if (signature === '' || signature === board.nudgedFor) return
  await changeBoard($, b => ({ ...b, nudgedFor: signature }))
  const nudge = nudgeText(idleNudgeMinutes, tasks, board.order, board.goals)
  await $.prompt.submit({ text: nudge })
  noteTiming('note.nudge', 0, nudge.length)
}

// The board CLI's requests (hooks/requests.ts). A coordinator outside the
// sessions asks this board for a change with a file; the board applies it as
// the pane would, tells Claude under the coordinator's header, and answers
// with a receipt the CLI waits for. The board's own task calls pass the start
// gate as the pane's do: the gate holds Claude's calls only.
async function requestPaths($: EngineInterface) {
  const { sessionId, boardFile } = await where($)
  const folder = boardFile.slice(0, boardFile.lastIndexOf('/'))
  return {
    sessionId,
    requests: `${folder}/requests/${sessionId}`,
    receipts: `${folder}/receipts/${sessionId}`,
    presence: `${folder}/presence/${sessionId}.json`,
    timingsFile: `${folder}/timings/${sessionId}.json`,
  }
}

async function writePresence($: EngineInterface): Promise<void> {
  const { sessionId, presence, timingsFile } = await requestPaths($)
  const at = new Date(await $.clock.now()).toISOString()
  await $.fs.write(presence, `${JSON.stringify({ sessionId, boardVersion: BOARD_VERSION, coordinatorChanges, at }, null, 2)}\n`)
  if (timingsOn && isTimingsChanged) {
    isTimingsChanged = false
    await $.fs.write(timingsFile, timingsFileText(sessionId, BOARD_VERSION, timingsSince, at, timings))
  }
}

async function receiptFor($: EngineInterface, requestId: string, kind: string, status: Receipt['status'], reason: string, extra: Partial<Receipt> = {}): Promise<Receipt> {
  const at = new Date(await $.clock.now()).toISOString()
  return { requestId, sessionId: await $.session.id(), kind, status, reason, changed: [], boardVersion: BOARD_VERSION, at, ...extra }
}

// Claude Code 2.1.332 has no `$.fs.rename` or `$.fs.remove`, so the board
// claims a request by its receipt: `applying` before it applies it, the answer
// after. The CLI reads a receipt it cannot parse (half written) again.
async function writeReceipt($: EngineInterface, receipt: Receipt): Promise<void> {
  const { receipts } = await requestPaths($)
  await $.fs.write(`${receipts}/${receipt.requestId}.json`, `${JSON.stringify(receipt, null, 2)}\n`)
}

// The request file of an answered request goes; where the engine cannot remove
// a file, the CLI removes it once it read the answer.
async function dropRequest($: EngineInterface, path: string): Promise<void> {
  try {
    await $.fs.remove(path)
  } catch {
    // swallow-ok: the receipt keeps the request from running again
  }
}

// A request the board was applying when it stopped: whether it was applied is
// not known, so it is not applied again.
async function recoverApplying($: EngineInterface): Promise<void> {
  const { receipts } = await requestPaths($)
  if (!(await $.fs.exists(receipts))) return
  for (const entry of await $.fs.list(receipts)) {
    if (!REQUEST_FILE.test(entry.name)) continue
    let held: Partial<Receipt> | null = null
    try {
      held = JSON.parse(String(await $.fs.read(`${receipts}/${entry.name}`))) as Partial<Receipt>
    } catch {
      continue
    }
    if (held?.status !== 'applying') continue
    const reason = 'The board stopped while it applied this request, so it may or may not have been applied: read the board before you send it again.'
    await writeReceipt($, await receiptFor($, entry.name.slice(0, -'.json'.length), held.kind ?? '', 'unknown', reason))
  }
}

// Each request in the order it came; one with a receipt already is not run again.
async function readRequests($: EngineInterface): Promise<void> {
  if (!isBoardStarted || isReadingRequests) return
  isReadingRequests = true
  try {
    const { requests, receipts } = await requestPaths($)
    if (!(await $.fs.exists(requests))) return
    const entries = (await $.fs.list(requests)).filter(entry => REQUEST_FILE.test(entry.name))
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))
    for (const entry of entries) {
      const id = entry.name.slice(0, -'.json'.length)
      const path = `${requests}/${entry.name}`
      if (await $.fs.exists(`${receipts}/${id}.json`)) {
        await dropRequest($, path)
        continue
      }
      const text = String(await $.fs.read(path))
      await writeReceipt($, await receiptFor($, id, requestKind(text), 'applying', ''))
      await writeReceipt($, await answerRequest($, id, text))
      await dropRequest($, path)
    }
  } finally {
    isReadingRequests = false
  }
}

async function answerRequest($: EngineInterface, id: string, text: string): Promise<Receipt> {
  const request = parseRequest(text, id)
  if (typeof request === 'string') return receiptFor($, id, requestKind(text), 'refused', request)
  if (!coordinatorChanges) return receiptFor($, id, request.kind, 'refused', COORDINATOR_OFF)
  try {
    return await applyRequest($, request)
  } catch (error) {
    return receiptFor($, id, request.kind, 'failed', errorText(error))
  }
}

const callFailure = (ran: { deny?: string; isError?: boolean; text?: string }): { status: 'refused' | 'failed'; reason: string } | null =>
  ran.deny !== undefined ? { status: 'refused', reason: ran.deny } : ran.isError === true ? { status: 'failed', reason: ran.text ?? 'the tool reported an error' } : null

const coordinatorChange = (key: string, text: string): PendingChange => ({ key: `coord:${key}`, text, by: 'coordinator' })

async function applyRequest($: EngineInterface, request: Request): Promise<Receipt> {
  const applied = (changed: string[], extra: Partial<Receipt> = {}) => receiptFor($, request.id, request.kind, 'applied', '', { changed, ...extra })
  const refused = (reason: string) => receiptFor($, request.id, request.kind, 'refused', reason)
  const at = new Date(await $.clock.now()).toISOString()
  if (request.kind === 'message') {
    const entry: MessageEntry = { id: `coordinator-${request.id}`, dir: 'in', peer: 'Coordinator', address: 'local:coordinator', text: clip(request.text), at, isHandled: true }
    await changeBoard($, b => ({ ...b, messages: [...b.messages, entry] }))
    await queueChange($, coordinatorChange(`message:${request.id}`, `the coordinator says:\n${request.text}`))
    await flushChanges($)
    const woke = await wakeForCoordinator($)
    return applied([woke ? 'message delivered; the idle session started a turn for it' : 'message delivered; Claude reads it now, or at its next turn when busy'])
  }
  if (request.kind.startsWith('goal.')) {
    const verdict = goalChange(await read($, boardAtom), request)
    if (typeof verdict === 'string') return refused(verdict)
    const board = await changeBoard($, b => ({ ...b, goals: verdict.goals }))
    await queueChange($, coordinatorChange('goals', verdict.line))
    return applied([verdict.line], { goals: board.goals, goalsRevision: goalsRevision(board.goals) })
  }
  await refreshTasks($, true)
  const tasks = await read($, tasksAtom)
  const { goals } = await read($, boardAtom)
  switch (request.kind) {
    case 'task.add': {
      const subject = taggedSubject(request.subject, request.goal, goals)
      if (typeof subject !== 'string') return refused(subject.refusal)
      const description = request.from ? withNote(request.description, movedInNote(request.from, at)) : request.description
      if (await isTaskToolsOff($)) return refused(TASK_TOOLS_OFF)
      const ran = await $.tool.call({ tool: 'TaskCreate', subject, description })
      const failure = callFailure(ran)
      if (failure !== null) return receiptFor($, request.id, request.kind, failure.status, `TaskCreate: ${failure.reason}`)
      const id = (ran.result as { task?: { id?: string } } | undefined)?.task?.id ?? ''
      if (id === '') return receiptFor($, request.id, request.kind, 'failed', 'TaskCreate gave no task id.')
      const line = request.from
        ? `added task #${id}: ${quote(subject)}, moved here from session ${request.from.name || request.from.sessionId.slice(0, 8)} (task #${request.from.taskId} there)`
        : `added task #${id}: ${quote(subject)}`
      const more: TaskFields = { ...(request.status ? { status: request.status } : {}), ...(request.owner !== undefined ? { owner: request.owner } : {}) }
      if (Object.keys(more).length > 0) {
        const updated = callFailure(await $.tool.call({ tool: 'TaskUpdate', taskId: id, ...more }))
        if (updated !== null) {
          await queueChange($, coordinatorChange(`task:${id}:new`, line))
          return receiptFor($, request.id, request.kind, 'failed', `Task #${id} was added, but setting its status or owner failed: ${updated.reason}`, { changed: [line], task: { id, subject, status: 'pending' } })
        }
      }
      await refreshTasks($, true)
      await queueChange($, coordinatorChange(`task:${id}:new`, line))
      return applied([line], { task: { id, subject, status: request.status ?? 'pending' } })
    }
    case 'task.edit': {
      const task = findTask(tasks, request.task)
      if (task === undefined) return refused(`There is no task #${request.task} on this board.`)
      const subject = editedSubject(task.subject, request.subject, request.goal, goals)
      if (subject !== undefined && typeof subject !== 'string') return refused(subject.refusal)
      const fields: TaskFields = {
        ...(subject !== undefined ? { subject } : {}),
        ...(request.description !== undefined ? { description: request.description } : {}),
        ...(request.status ? { status: request.status } : {}),
        ...(request.owner !== undefined ? { owner: request.owner } : {}),
      }
      const failure = callFailure(await $.tool.call({ tool: 'TaskUpdate', taskId: task.id, ...fields }))
      if (failure !== null) return receiptFor($, request.id, request.kind, failure.status, `TaskUpdate: ${failure.reason}`)
      const lines = [
        ...(fields.subject !== undefined ? [`task #${task.id} renamed to ${quote(fields.subject)}`] : []),
        ...(fields.description !== undefined ? [fields.description.trim() === '' ? `task #${task.id} description cleared` : `task #${task.id} description now:\n${fields.description.trim()}`] : []),
        ...(request.status ? [`task #${task.id} set to ${STATUS_LABEL[request.status].toLowerCase()}`] : []),
        ...(fields.owner !== undefined ? [fields.owner === '' ? `task #${task.id} owner cleared` : `task #${task.id} owner set to ${quote(fields.owner)}`] : []),
      ]
      for (const [n, line] of lines.entries()) await queueChange($, coordinatorChange(`task:${task.id}:edit:${request.id}:${n}`, line))
      await refreshTasks($, true)
      const now = findTask(await read($, tasksAtom), task.id)
      return applied(lines, { task: { id: task.id, subject: now?.subject ?? task.subject, status: now?.status ?? task.status } })
    }
    case 'task.delete': {
      const task = findTask(tasks, request.task)
      if (task === undefined) return refused(`There is no task #${request.task} on this board.`)
      const failure = callFailure(await $.tool.call({ tool: 'TaskUpdate', taskId: task.id, status: 'deleted' }))
      if (failure !== null) return receiptFor($, request.id, request.kind, failure.status, `TaskUpdate: ${failure.reason}`)
      await changeBoard($, b => ({ ...b, order: b.order.filter(one => one !== task.id) }))
      await refreshTasks($, true)
      const line = `deleted task #${task.id} (${quote(task.subject)})`
      await queueChange($, coordinatorChange(`task:${task.id}:deleted`, line))
      return applied([line], { task: { id: task.id, subject: task.subject, status: 'deleted' } })
    }
    case 'task.move-out': {
      const task = findTask(tasks, request.task)
      if (task === undefined) return refused(`There is no task #${request.task} on this board.`)
      const description = withNote(task.description, movedOutNote(request.to, at))
      const failure = callFailure(await $.tool.call({ tool: 'TaskUpdate', taskId: task.id, status: 'completed', description }))
      if (failure !== null) return receiptFor($, request.id, request.kind, failure.status, `TaskUpdate: ${failure.reason}`)
      await refreshTasks($, true)
      const line = `task #${task.id} (${quote(task.subject)}) moved to session ${request.to.name || request.to.sessionId.slice(0, 8)} as task #${request.to.taskId}: it is completed here; do not work on it in this session`
      await queueChange($, coordinatorChange(`task:${task.id}:moved`, line))
      return applied([line], { task: { id: task.id, subject: task.subject, status: 'completed' } })
    }
    default:
      return refused('Not a request this board applies.')
  }
}

// An idle main loop starts a turn for the coordinator's instruction. The turn
// is the plugin's, framed as its message, and counts as no act of the person.
async function wakeForCoordinator($: EngineInterface): Promise<boolean> {
  if ((await read($, turnStateAtom)) !== 'idle' || isWakePending) return false
  isWakePending = true
  try {
    const submitted = (await $.prompt.submit({ text: COORDINATOR_WAKE })) as { drop?: unknown }
    if (submitted.drop === undefined) return true
    isWakePending = false
    return false
  } catch (error) {
    isWakePending = false
    throw error
  }
}

// Registers `/board`, then loads the board and starts the poll, once per load.
// A process that holds no session refuses the register ("no session is bound
// in this process": the terminal a session left for the background still
// reloads the mod). Nothing else works there either, so the board waits, and
// the next turn or client attach tries again. True once the board runs.
// Whether the model has the task tools; null when the list could not be read.
async function readToolNames($: EngineInterface): Promise<boolean | null> {
  try {
    return hasTaskTools((await $.tool.list()).map(tool => tool.name))
  } catch {
    return null
  }
}

// Read at the board's start and at each turn until the tools are there. A
// state the button set (checking, restart, manual) stays until they come.
async function readTaskTools($: EngineInterface): Promise<void> {
  const held = await read($, taskToolsAtom)
  if (held.state === 'on') return
  const has = await readToolNames($)
  if (has === null) return
  const { settingsFile } = await where($)
  if (has) await update($, taskToolsAtom, () => ({ state: 'on', path: settingsFile, reason: '' }))
  else if (held.state === 'unknown') await update($, taskToolsAtom, () => ({ state: 'off', path: settingsFile, reason: '' }))
}

// True only when the board read that the tools are missing: an unread list
// lets the call go, and the engine answers it.
async function isTaskToolsOff($: EngineInterface): Promise<boolean> {
  const { state } = await read($, taskToolsAtom)
  return state !== 'on' && state !== 'unknown'
}

// The Turn on button: sets the variable in the session's settings.json, then
// reads the tools again. It writes nothing to a file it cannot read as a JSON
// object, and nothing when the variable is set already.
async function turnOnTaskTools($: EngineInterface): Promise<void> {
  const { settingsFile } = await where($)
  const set = (state: TaskTools['state'], reason = '') => update($, taskToolsAtom, () => ({ state, path: settingsFile, reason }))
  let text: string | null
  try {
    text = (await $.fs.exists(settingsFile)) ? String(await $.fs.read(settingsFile)) : null
  } catch (error) {
    await set('manual', `the board could not read it (${errorText(error)})`)
    return
  }
  const next = settingsWithTaskTools(text)
  if ('refusal' in next) {
    await set('manual', next.refusal)
    return
  }
  if ('text' in next) {
    try {
      await $.fs.write(settingsFile, next.text)
    } catch (error) {
      await set('manual', `the board could not write it (${errorText(error)})`)
      return
    }
    if (String(await $.fs.read(settingsFile)) !== next.text) {
      await set('manual', 'the file changed while the board wrote it')
      return
    }
  }
  await set('checking')
  $.clock.after(TASK_TOOLS_RECHECK_MS, () => run($, recheckTaskTools($), 'Reading the task tools'))
}

async function recheckTaskTools($: EngineInterface): Promise<void> {
  const { settingsFile } = await where($)
  if (!(await readToolNames($))) {
    await update($, taskToolsAtom, () => ({ state: 'restart', path: settingsFile, reason: '' }))
    return
  }
  await update($, taskToolsAtom, () => ({ state: 'on', path: settingsFile, reason: '' }))
  await $.ui.toast('The task tools are on.')
  await queueChange($, { key: 'task-tools', text: 'the person turned on the task tools: TaskCreate, TaskUpdate, TaskList and TaskGet are there now' })
}

async function startBoard($: EngineInterface): Promise<boolean> {
  if (!isCommandRegistered) {
    try {
      await $.command.register({ name: 'board', description: 'Open the project board: tasks, name, background, goals' })
      isCommandRegistered = true
    } catch {
      return false
    }
  }
  for (const spec of [NOTE_FINDING_SPEC, CLOSE_FINDING_SPEC, LOG_DECISION_SPEC, SEARCH_DECISIONS_SPEC, SEARCH_FINDINGS_SPEC, ADD_GOAL_SPEC]) {
    if (registeredTools.has(spec.name)) continue
    try {
      await $.tool.register(spec)
      registeredTools.add(spec.name)
    } catch {
      // The command went through, so this is no unbound session: the tool
      // stays away for this load, and the board runs without it.
    }
  }
  if (isBoardStarted) return true
  isBoardStarted = true
  // The window of the sums starts with the board, by the engine's clock as every other time here.
  if (timingsOn && timingsSince === '') timingsSince = new Date(await $.clock.now()).toISOString()
  try {
    await loadBoard($)
    await refreshTasks($, true)
  } catch (error) {
    await showNotice($, `Loading the board failed: ${errorText(error)}`)
  }
  await readTaskTools($)
  if ((await read($, pendingAtom)).length > 0) scheduleFlush($)
  try {
    await recoverApplying($)
    await writePresence($)
  } catch (error) {
    await showNotice($, `Starting the board CLI requests failed: ${errorText(error)}`)
  }
  $.clock.every(REQUEST_POLL_MS, () => run($, timed('requests.poll', () => readRequests($)), 'Reading the board CLI requests'))
  $.clock.every(PRESENCE_MS, () => run($, timed('presence', () => writePresence($)), 'Writing the board presence file'))
  if (isNewProcess) {
    isNewProcess = false
    try {
      await restarted($)
    } catch (error) {
      await showNotice($, `Checking the subagents after the restart failed: ${errorText(error)}`)
    }
  }
  $.clock.every(TASK_POLL_MS, () => {
    void timed('tasks.poll', () => pollTasks($))
  })
  $.clock.every(PR_REFRESH_MS, () => {
    void timed('prs.refresh', () => readShownPrs($))
  })
  // A reload while the main loop is idle waits again from the reload.
  await armIdleNudge($)
  return true
}

// Opens the pane; true when a surface draws it. A plugin's own open waits
// undrawn in a narrow terminal (below 144 columns, 110 once asked); one that
// answers the person's command or prompt is placed at any width.
async function openPane($: EngineInterface, focus: boolean): Promise<boolean> {
  const opened = await $.ui.open({ id: PANE, title: TITLE, ...(focus ? { focus: true } : {}) })
  const isPlaced = (opened as { isPlaced?: boolean }).isPlaced === true
  if (isPlaced) await update($, paneWantedAtom, () => true)
  return isPlaced
}

// At a turn the person started: the pane they had open, gone since (a
// reload closes every plugin's pane), opens again, at any width.
async function restorePane($: EngineInterface): Promise<void> {
  if (!(await read($, paneWantedAtom))) return
  const panes = await $.ui.panes()
  if (panes.some(pane => pane.id === PANE && pane.isPlaced)) return
  await openPane($, false)
}

export const register: Register = (on, options) => {
  const marker = (options as Record<string, unknown>).codex_marker
  codexMarker = typeof marker === 'string' && marker.trim() !== '' ? marker : DEFAULT_CODEX_MARKER
  const minutes = (options as Record<string, unknown>).idle_nudge_minutes
  idleNudgeMinutes = typeof minutes === 'number' && Number.isFinite(minutes) ? minutes : 0
  const inFull = (options as Record<string, unknown>).decisions_in_full
  decisionsInFull = typeof inFull === 'number' && Number.isFinite(inFull) && inFull >= 0 ? inFull : DECISIONS_IN_FULL
  coordinatorChanges = (options as Record<string, unknown>).coordinator_changes === true
  timingsOn = (options as Record<string, unknown>).timings === true

  // Claude's note_finding: the finding goes on the board; Claude is told its id.
  on('tool.run', { tool: NOTE_FINDING_TOOL }, async ($, e) => {
    const input = findingInput(e as unknown as Record<string, unknown>)
    if (typeof input === 'string') return { deny: input }
    const f = await addFinding($, input.title, 'claude', { detail: input.detail, location: input.location, severity: input.severity })
    return { result: `Noted finding ${f.id} (${f.severity}) on the project board: ${f.title}` }
  }).catch(() => ({ deny: 'The project board could not note the finding.' }))

  // Claude's close_finding: an open or tasked finding closes as fixed or as not
  // a bug, with Claude's note; the person sees it in the Bugs tab and can reopen it.
  on('tool.run', { tool: CLOSE_FINDING_TOOL }, async ($, e) => {
    const input = closeInput(e as unknown as Record<string, unknown>)
    if (typeof input === 'string') return { deny: input }
    const held = (await read($, boardAtom)).findings.find(f => f.id === input.id)
    if (!held) return { deny: `No finding ${input.id} is on this session's board.` }
    if (isClosed(held)) return { deny: `Finding ${input.id} is closed already (${held.status === 'fixed' ? 'fixed' : 'not a bug'}).` }
    const at = new Date(await $.clock.now()).toISOString()
    const f = await changeFinding($, input.id, x => (isClosed(x) ? x : closedFinding(x, input.outcome, input.note, 'claude', at)))
    if (!f || f.closedAt !== at) return { deny: `Finding ${input.id} changed meanwhile; read the board and try again.` }
    const how = input.outcome === 'fixed' ? 'fixed' : 'not a bug'
    tellPerson($, `Claude closed bug ${f.id} as ${how}: ${f.title}`)
    return { result: `Closed finding ${f.id} as ${how}: ${f.title}. The person sees it in the board's Bugs tab with your note and can reopen it.` }
  }).catch(() => ({ deny: 'The project board could not close the finding.' }))

  // Claude's log_decision: a decision the person gave (unconfirmed until they
  // confirm it) or an open question for them; Claude is told its id.
  on('tool.run', { tool: LOG_DECISION_TOOL }, async ($, e) => {
    const at = new Date(await $.clock.now()).toISOString()
    const input = decisionInput(e as unknown as Record<string, unknown>, at)
    if (typeof input === 'string') return { deny: input }
    if ('answerTo' in input) {
      const held = (await read($, boardAtom)).decisions.find(d => d.id === input.answerTo)
      if (!held || held.status === 'withdrawn') return { deny: `No decision ${input.answerTo} stands in this session's log.` }
      await changeBoard($, b => ({
        ...b,
        decisions: b.decisions.map(d =>
          d.id === input.answerTo ? { ...d, status: 'decided', answer: input.answer, words: input.words, by: 'claude', isConfirmed: false, decidedAt: at } : d,
        ),
      }))
      return { result: `Recorded the person's answer to ${input.answerTo}; it shows unconfirmed until they confirm it in the board.` }
    }
    const board = await changeBoard($, b => ({ ...b, decisions: appendDecisions(b.decisions, [input]) }))
    const d = board.decisions.at(-1) as Decision
    return {
      result:
        d.status === 'open'
          ? `Posted decision ${d.id} to the person's decision log as an open question. Name ${d.id} when you ask in chat; record their chat answer with id ${d.id}, or their pick in the board comes as a note.`
          : `Logged decision ${d.id} as recorded by you; it shows unconfirmed until the person confirms it in the board.`,
    }
  }).catch(() => ({ deny: 'The project board could not log the decision.' }))

  // Claude's search_decisions: the matching entries of the session's log.
  on('tool.run', { tool: SEARCH_DECISIONS_TOOL }, async ($, e) => {
    const query = String((e as unknown as Record<string, unknown>).query ?? '').trim()
    if (query === '') return { deny: 'Give the words to search for.' }
    const found = searchDecisions((await read($, boardAtom)).decisions.filter(d => d.movedTo === ''), query)
    const project = await loadProjectLog($)
    const inProject = searchDecisions(project.decisions, query)
    const lines: string[] = []
    if (found.length + inProject.length === 0) lines.push(`No decision in this session's log or the project log of ${project.repo} holds every word of ${JSON.stringify(query)}.`)
    else lines.push(`${found.length + inProject.length} decision${found.length + inProject.length === 1 ? ' holds' : 's hold'} ${JSON.stringify(query)}:`)
    lines.push(...found.map(d => decisionResultLine(d, isIdQuery(query))), ...inProject.map(d => projectResultLine(d, project.repo)))
    if (project.error !== '') lines.push(`(${project.error})`)
    return { result: lines.join('\n') }
  }).catch(() => ({ deny: 'The project board could not search the decisions.' }))

  // Claude's search_findings: the findings of the Bugs tab that hold the words,
  // or the one with the id, in full.
  on('tool.run', { tool: SEARCH_FINDINGS_TOOL }, async ($, e) => {
    const query = String((e as unknown as Record<string, unknown>).query ?? '').trim()
    if (query === '') return { deny: 'Give the words to search for, or the id of a finding (f12).' }
    const found = searchFindings((await read($, boardAtom)).findings, query)
    if (found.length === 0) return { result: `No finding on this session's board holds every word of ${JSON.stringify(query)}.` }
    const isFull = isFindingId(query)
    return { result: [`${found.length} finding${found.length === 1 ? ' holds' : 's hold'} ${JSON.stringify(query)}:`, ...found.map(f => findingResultLine(f, isFull))].join('\n') }
  }).catch(() => ({ deny: 'The project board could not search the findings.' }))

  // Claude's add_goal: a goal at the end of the list, marked as Claude's. Only
  // the person ticks, moves, edits or deletes goals, so its tasks start only
  // once it is the primary or the secondary goal: when the goals before it are
  // done or the person moves it.
  on('tool.run', { tool: ADD_GOAL_TOOL }, async ($, e) => {
    const input = goalInput(e as unknown as Record<string, unknown>)
    if (typeof input === 'string') return { deny: input }
    const same = sameGoal((await read($, boardAtom)).goals, input.text)
    if (same) return { deny: `Goal ${same.id} on the board says this already: ${same.text}` }
    let id = ''
    const board = await changeBoard($, b => {
      id = newGoalId(b.goals)
      return { ...b, goals: [...b.goals, { id, text: input.text, isDone: false, by: 'claude' as const }] }
    })
    tellPerson($, `Claude added goal ${id}: ${input.text}`)
    return { result: addGoalResult(board.goals, id) }
  }).catch(() => ({ deny: 'The project board could not add the goal.' }))

  on('session.start', async ($, e, next) => {
    await noteProcessStart($)
    if ((await startBoard($)) && e.isInteractive) run($, openPane($, false), 'Opening the board')
    return next(e)
  }).catch(($, e, next) => next(e))

  // A client joined (a terminal attached to a background session, a phone):
  // the session may be bound only now.
  on('session.attach', async ($, e, next) => {
    await startBoard($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // The person closed the pane by hand: it stays closed until they open it.
  on('ui.close', ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') run($, update($, paneWantedAtom, () => false), 'Closing the board')
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'board' }, async $ => {
    await update($, paneWantedAtom, () => true)
    await openPane($, true)
    await refreshTasks($, true)
    return { text: 'Project board opened.' }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      try {
        await turnStarted($)
      } catch (error) {
        await showNotice($, `Noting the turn start failed: ${errorText(error)}`)
      }
    }
    if (e.agentId === undefined && (await startBoard($))) {
      await timed('turn.start', async () => {
        try {
          await restorePane($)
        } catch (error) {
          await showNotice($, `Opening the board again failed: ${errorText(error)}`)
        }
        let wereRowsDropped = false
        try {
          wereRowsDropped = await timed('scan', () => scanRows($))
          await refreshPlan($)
        } catch (error) {
          await showNotice($, `Reading the messages failed: ${errorText(error)}`)
        }
        try {
          await timed('sync', () => syncAtTurnStart($, wereRowsDropped))
        } catch (error) {
          await showNotice($, `Sending the board to Claude failed: ${errorText(error)}`)
        }
        await readTaskTools($)
      })
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // Claude's own task calls: the list shows them at once instead of at the
  // next poll. Observe only.
  // A main-loop turn ended, answered, stopped or failed: the main loop is idle
  // until the next turn starts. A subagent's turn end raises this too, with its
  // agentId, and leaves the main loop as it is.
  on('turn.complete', ($, e, next) => {
    if (e.agentId === undefined) run($, turnEnded($), 'Noting the turn end')
    return next(e)
  }).catch(($, e, next) => next(e))

  // While a goal is open, every task names its goal (or [no-goal]) at the
  // start of its subject: the model's TaskCreate without one, in the main loop
  // or a subagent, is refused before it runs. The pane's own calls pass.
  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    if (next.origin.plugin === 'engine') {
      const refusal = createRefusal((await read($, boardAtom)).goals, String((e as { subject?: unknown }).subject ?? ''))
      if (refusal !== null) return { deny: refusal }
    }
    const ran = await next(e)
    void refreshAfterTaskTool($)
    return ran
  }).catch(($, e, next) => next(e))

  // Only the person deletes tasks, in the pane (decision d13), and the
  // coordinator through the board CLI: the model's TaskUpdate to `deleted`, in
  // the main loop or a subagent, is refused before it runs. The engine raises
  // the model's calls; the pane's delete and a coordinator's request are this
  // plugin's `$.tool.call`, which `next.origin` names.
  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    if (isClaudeDelete(e, next.origin.plugin)) return { deny: DELETE_REFUSAL }
    // While a goal is open: an open task keeps its goal tag through a rename,
    // and the model starts only tasks of the primary goal, the secondary goal
    // or [no-goal]. The start of a secondary task comes back with the
    // reminder to go back to the primary.
    let note: string | null = null
    if (next.origin.plugin === 'engine') {
      const verdict = await goalVerdict($, e as { taskId?: unknown; subject?: unknown; status?: unknown })
      if (verdict.refusal !== null) return { deny: verdict.refusal }
      note = verdict.note
    }
    const ran = await next(e)
    void refreshAfterTaskTool($)
    return note === null || ran.deny !== undefined ? ran : { ...ran, context: [...(ran.context ?? []), note] }
  }).catch(($, e, next) => (!next.called && isClaudeDelete(e, next.origin.plugin) ? { deny: DELETE_REFUSAL } : next(e)))

  // A main-loop command that merges PRs with `gh pr merge`: the open tasks
  // that name them reach the model with the command's result. Any other
  // command passes at once.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const command = (e as { command?: unknown }).command
    const merge = e.agentId === undefined && typeof command === 'string' ? mergeTargets(command) : null
    if (merge === null) return next(e)
    const startedAt = await $.clock.now()
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    const note = await mergeNoteAfter($, merge, startedAt)
    return note === null ? ran : { ...ran, context: [...(ran.context ?? []), note] }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const E = $.ui.resolve(e)
    const board = await read($, boardAtom)
    const tasks = await read($, tasksAtom)
    const view = await read($, viewAtom)
    const act: PaneActions = {
      draft: (key, text) => {
        drafts.set(key, text)
      },
      tab: tab => run($, switchTab($, tab), 'Switching tabs'),
      openTask: id => run($, update($, viewAtom, v => ({ ...v, taskId: id, confirmDelete: null })), 'Opening the task'),
      back: () => run($, update($, viewAtom, v => ({ ...v, taskId: null, confirmDelete: null })), 'Going back'),
      addTask: subject => run($, addTask($, subject), 'Adding the task'),
      setSubject: (id, subject) => run($, setSubject($, id, subject), 'Renaming the task'),
      setDescription: (id, text) => run($, setDescription($, id, text), 'Saving the description'),
      setStatus: (id, status) => run($, setStatus($, id, status), 'Changing the status'),
      moveTask: (id, how) => run($, reorderTask($, id, how), 'Moving the task'),
      askDelete: id => run($, update($, viewAtom, v => ({ ...v, confirmDelete: id })), 'Deleting'),
      deleteTask: id => run($, deleteTask($, id), 'Deleting the task'),
      cancelDelete: () => run($, update($, viewAtom, v => ({ ...v, confirmDelete: null })), 'Keeping the task'),
      toggleDone: () => run($, update($, viewAtom, v => ({ ...v, showDone: !v.showDone })), 'Showing done tasks'),
      turnOnTaskTools: () => run($, turnOnTaskTools($), 'Turning on the task tools'),
      setName: name => run($, setName($, name), 'Saving the name'),
      setBackground: text => run($, setBackground($, text), 'Saving the background'),
      addGoal: text => run($, addGoal($, text), 'Adding the goal'),
      openGoal: id => run($, update($, viewAtom, v => ({ ...v, goalId: id })), 'Opening the goal'),
      setGoalText: (id, text) => run($, setGoalText($, id, text), 'Saving the goal'),
      toggleGoal: id => run($, toggleGoal($, id), 'Marking the goal'),
      moveGoal: (id, how) => run($, reorderGoal($, id, how), 'Moving the goal'),
      deleteGoal: id => run($, deleteGoal($, id), 'Deleting the goal'),
      openMessage: id => run($, update($, viewAtom, v => ({ ...v, messageId: id, composeTo: null })), 'Opening the message'),
      closeMessage: () => run($, update($, viewAtom, v => ({ ...v, messageId: null, composeTo: null })), 'Going back'),
      toggleHandled: () => run($, update($, viewAtom, v => ({ ...v, showHandled: !v.showHandled })), 'Showing handled messages'),
      markHandled: id => run($, changeMessage($, id, x => ({ ...x, isHandled: !x.isHandled })), 'Marking the message'),
      askClaude: id => run($, askClaude($, id), 'Asking Claude'),
      reply: (id, text) => run($, replyTo($, id, text), 'Sending the reply'),
      compose: to => run($, update($, viewAtom, v => ({ ...v, composeTo: to, messageId: null })), 'Writing a message'),
      sendNew: (to, text) => run($, sendFromPane($, to, to, text, `compose-${to}`), 'Sending the message'),
      refreshMessages: () => run($, refreshMessages($), 'Reading the messages'),
      addPr: text => run($, addPr($, text), 'Adding the PR'),
      openPr: url => run($, update($, viewAtom, v => ({ ...v, prUrl: url })), 'Opening the PR'),
      closePr: () => run($, update($, viewAtom, v => ({ ...v, prUrl: null })), 'Going back'),
      refreshPr: url => run($, readPr($, url), 'Reading the PR'),
      refreshPrs: () => run($, readPrs($, openPrUrls(board)), 'Reading the PRs'),
      removePr: url => run($, removePr($, url), 'Removing the PR'),
      addFinding: title => run($, addFindingFromPane($, title), 'Adding the finding'),
      openFinding: id => run($, update($, viewAtom, v => ({ ...v, findingId: id })), 'Opening the finding'),
      closeFinding: () => run($, update($, viewAtom, v => ({ ...v, findingId: null })), 'Going back'),
      setFinding: (id, field, value) => run($, setFinding($, id, field, value), 'Saving the finding'),
      findingToTask: id => run($, findingToTask($, id), 'Making the task'),
      toggleFinding: id => run($, toggleFinding($, id), 'Changing the finding'),
      addDecision: text => run($, addDecision($, text), 'Logging the decision'),
      openDecision: id => run($, update($, viewAtom, v => ({ ...v, decisionId: id })), 'Opening the decision'),
      closeDecision: () => run($, update($, viewAtom, v => ({ ...v, decisionId: null })), 'Going back'),
      decide: (id, answer) => run($, decide($, id, answer, drafts.get(`decision-words-${id}`) ?? ''), 'Deciding'),
      decideOther: (id, text) => run($, decide($, id, text, text), 'Deciding'),
      confirmDecision: id => run($, confirmDecision($, id), 'Confirming the decision'),
      reopenDecision: id => run($, reopenDecision($, id), 'Reopening the decision'),
      withdrawDecision: id => run($, withdrawDecision($, id), 'Withdrawing the decision'),
      decisionPage: page => run($, update($, viewAtom, v => ({ ...v, decisionPage: Math.max(0, page) })), 'Turning the page'),
      linkPlan: path => run($, linkPlan($, path), 'Linking the plan'),
      editPlan: () => run($, editPlan($), 'Opening the plan'),
      closePlan: () => {
        drafts.delete('plan-text')
        run($, update($, viewAtom, v => ({ ...v, isEditingPlan: false })), 'Going back')
      },
      reloadPlan: () => run($, loadPlan($), 'Reading the plan'),
      unlinkPlan: () => run($, unlinkPlan($), 'Unlinking the plan'),
      savePlan: text => run($, savePlan($, text), 'Saving the plan'),
      openAgent: id => run($, openAgent($, id), 'Opening the subagent'),
      closeAgent: () => run($, update($, viewAtom, v => ({ ...v, agentId: null })), 'Going back'),
      agentPage: page => run($, update($, viewAtom, v => ({ ...v, agentPage: Math.max(0, page) })), 'Turning the page'),
      messageAgent: (id, text) => run($, messageAgent($, id, text), 'Sending the message'),
      refreshAgents: () => run($, followAgents($, []), 'Reading the subagents'),
      moveToProject: id => run($, moveToProject($, id), 'Moving the decision to the project log'),
      addProjectDecision: text => run($, addProjectDecision($, text), 'Logging the project decision'),
      openProjectDecision: id => run($, update($, viewAtom, v => ({ ...v, projectDecisionId: id })), 'Opening the project decision'),
      closeProjectDecision: () => run($, update($, viewAtom, v => ({ ...v, projectDecisionId: null })), 'Going back'),
      pinProject: (id, isPinned) => run($, changeProjectDecision($, id, d => ({ ...d, isPinned }), isPinned ? 'pinned' : 'unpinned'), 'Pinning the decision'),
      withdrawProject: (id, isWithdrawn) =>
        run($, changeProjectDecision($, id, d => ({ ...d, status: isWithdrawn ? 'withdrawn' : 'decided' }), isWithdrawn ? 'withdrew' : 'restored'), 'Changing the project decision'),
      projectPage: page => run($, update($, viewAtom, v => ({ ...v, projectPage: Math.max(0, page) })), 'Turning the page'),
    }
    const model = {
      board,
      tasks: orderedTasks(tasks, board.order),
      place: (id: string) => placeInGroup(tasks, board.order, id),
      view,
      draft: (key: string, stored: string) => drafts.get(key) ?? stored,
      columns: e.props.bodyColumns,
      isTerminal: e.surface === 'terminal',
      peers: await read($, peersAtom),
      rows: e.props.scroll.bodyRows,
      planText: await read($, planTextAtom),
      agentDetail: await read($, agentDetailAtom),
      projectLog: await read($, projectLogAtom),
      taskTools: await read($, taskToolsAtom),
    }
    return boardPane(E, model, act)
  })
}
