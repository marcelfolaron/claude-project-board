// Pure rules of the board: no `$`, so the tests call them directly.
import type { AgentEntry, BoardFile, Decision, Finding, Goal, MessageEntry, PendingChange, PrEntry, TaskRow, View } from '../types'
import { isStanding, toConfirm } from './decisions'
import type { PinRow } from './project'
import { waitingOn } from './messages'
import { GOAL_TAG_RULE, primaryGoal, readTag, secondaryGoal, untaggedLine } from './goals'
import { COORDINATOR_HEADER } from './requests'

// What the definition holds back, so that it stays small after each compaction.
// Measured 2026-12-14 on the 15 boards of the last 14 days: a median of 22,116
// characters, sent 258 times in 3 days (about once per compaction), the
// decisions 10–17k and the open findings up to 19k of it.
// The soft size of the definition, in characters: the person's target of
// 1,500–2,000 tokens (decision d34, 2026-12-14) at 3.5–4 characters a token.
// What must stay (name, background, goals and their rules, plan, task order,
// pins, what waits on the person, high findings) is always told, also past it;
// the newest decisions and the other open findings fill what is left of it,
// and the rest is counted, with the search that gives each one.
export const DEFINITION_BUDGET = 7000
// At most this many of the newest decisions go in full, while they fit; the
// option decisions_in_full sets it.
export const DECISIONS_IN_FULL = 3
// What a decision listed by its short form keeps of each part (fixed choices:
// an answer has a median of 19 characters, a question 779).
export const BRIEF_KEPT = { question: 100, answer: 120, words: 160 } as const
// A question that waits on the person keeps more of it: it is a blocker.
export const BLOCKER_QUESTION_KEPT = 200
// A change note keeps this much of a decided question; the answer and the
// person's words go whole.
export const CHANGE_QUESTION_KEPT = 200
// A listed finding that is not high keeps this much of its title.
export const FINDING_TITLE_KEPT = 90
// A send with no answer is told to Claude for 24 hours (a fixed choice); the
// Messages tab keeps it until the person stops waiting.
export const WAITING_TOLD_HOURS = 24
// A waited-on message is told by its first 160 characters (a fixed choice).
export const WAITING_TEXT_KEPT = 160

export const EMPTY_BOARD: BoardFile = {
  version: 2,
  sessionId: '',
  name: '',
  background: '',
  goals: [],
  order: [],
  definitionRow: null,
  messages: [],
  prs: [],
  findings: [],
  decisions: [],
  plan: null,
  agents: [],
  isToolsNoteSent: false,
  nudgedFor: '',
  pinsTold: '',
  rulesTold: '',
  updatedAt: '',
}

export const INITIAL_VIEW: View = {
  tab: 'tasks',
  taskId: null,
  goalId: null,
  messageId: null,
  composeTo: null,
  prUrl: null,
  findingId: null,
  decisionId: null,
  decisionPage: 0,
  isEditingPlan: false,
  agentId: null,
  agentPage: 0,
  projectDecisionId: null,
  projectPage: 0,
  confirmDelete: null,
  showDone: false,
  showHandled: false,
  notice: '',
  warning: '',
}

export type Move = 'top' | 'up' | 'down'

const isString = (value: unknown): value is string => typeof value === 'string'
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const str = (value: unknown): string => (isString(value) ? value : '')
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

function parseMessage(m: Record<string, unknown>): MessageEntry | null {
  if (!isString(m.id) || (m.dir !== 'in' && m.dir !== 'out')) return null
  return { id: m.id, dir: m.dir, peer: str(m.peer), address: str(m.address), text: str(m.text), at: str(m.at), isHandled: m.isHandled === true }
}

function parsePr(p: Record<string, unknown>): PrEntry | null {
  if (!isString(p.url)) return null
  const checks = isRecord(p.checks) ? p.checks : {}
  return {
    url: p.url,
    repo: str(p.repo),
    number: num(p.number),
    title: str(p.title),
    state: str(p.state),
    isDraft: p.isDraft === true,
    reviewDecision: str(p.reviewDecision),
    checks: { pass: num(checks.pass), fail: num(checks.fail), pending: num(checks.pending) },
    verdict: str(p.verdict),
    checkedAt: str(p.checkedAt),
    error: str(p.error),
    agentId: str(p.agentId),
  }
}

function parseAgent(a: Record<string, unknown>): AgentEntry | null {
  if (!isString(a.id) || a.id === '') return null
  return {
    id: a.id,
    parentId: str(a.parentId),
    description: str(a.description),
    type: str(a.type),
    model: str(a.model),
    effort: str(a.effort),
    isolation: str(a.isolation),
    isBackground: a.isBackground === true,
    name: str(a.name),
    status: str(a.status),
    startedAt: str(a.startedAt),
    tokens: num(a.tokens),
    cwd: str(a.cwd),
    seenAt: str(a.seenAt),
    isRead: a.isRead === true,
  }
}

function parseFinding(f: Record<string, unknown>): Finding | null {
  if (!isString(f.id) || !isString(f.title)) return null
  const severity = f.severity === 'low' || f.severity === 'high' ? f.severity : 'medium'
  const status = f.status === 'tasked' || f.status === 'fixed' || f.status === 'dismissed' ? f.status : 'open'
  const isClosed = status === 'fixed' || status === 'dismissed'
  const closedBy = isClosed && (f.closedBy === 'claude' || f.closedBy === 'person' || f.closedBy === 'task') ? f.closedBy : isClosed ? 'person' : ''
  return {
    id: f.id,
    title: f.title,
    detail: str(f.detail),
    location: str(f.location),
    severity,
    status,
    taskId: isString(f.taskId) ? f.taskId : null,
    by: f.by === 'person' ? 'person' : 'claude',
    at: str(f.at),
    closedBy,
    closeNote: isClosed ? str(f.closeNote) : '',
    closedAt: isClosed ? str(f.closedAt) : '',
  }
}

function parseDecision(d: Record<string, unknown>): Decision | null {
  if (!isString(d.id)) return null
  const status = d.status === 'open' || d.status === 'withdrawn' ? d.status : 'decided'
  const by = d.by === 'claude' || d.by === 'person' ? d.by : 'question'
  const options = Array.isArray(d.options)
    ? d.options.filter(isRecord).map(o => ({ label: str(o.label), effect: str(o.effect) }))
    : []
  return {
    id: d.id,
    sourceId: str(d.sourceId),
    question: str(d.question),
    options,
    recommendation: str(d.recommendation),
    status,
    answer: str(d.answer),
    words: str(d.words),
    by,
    isConfirmed: d.isConfirmed === true,
    at: str(d.at),
    decidedAt: str(d.decidedAt),
    movedTo: str(d.movedTo),
  }
}

function listOf<T>(value: unknown, parse: (item: Record<string, unknown>) => T | null): T[] {
  if (!Array.isArray(value)) return []
  return value.filter(isRecord).map(parse).filter((item): item is T => item !== null)
}

// The board file as stored, or null when it is not a version 1 or 2 board of
// this session (a later version is declined, never half read). Version 1 is
// read as version 2 with no messages, PRs or findings.
export function parseBoard(text: string, sessionId: string): BoardFile | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const b = raw as Record<string, unknown>
  if ((b.version !== 1 && b.version !== 2) || b.sessionId !== sessionId) return null
  const goals = Array.isArray(b.goals)
    ? b.goals.filter(
        (g): g is Goal =>
          typeof g === 'object' && g !== null && isString((g as Goal).id) && isString((g as Goal).text),
      )
    : []
  return {
    version: 2,
    sessionId,
    name: isString(b.name) ? b.name : '',
    background: isString(b.background) ? b.background : '',
    goals: goals.map(g => ({ id: g.id, text: g.text, isDone: g.isDone === true, ...(g.by === 'claude' ? { by: 'claude' as const } : {}) })),
    order: Array.isArray(b.order) ? b.order.filter(isString) : [],
    definitionRow: isString(b.definitionRow) ? b.definitionRow : null,
    messages: listOf(b.messages, parseMessage),
    prs: listOf(b.prs, parsePr),
    findings: listOf(b.findings, parseFinding),
    decisions: listOf(b.decisions, parseDecision),
    plan:
      isRecord(b.plan) && isString(b.plan.path) && b.plan.path !== ''
        ? { path: b.plan.path, by: b.plan.by === 'person' ? 'person' : 'plan-mode' }
        : null,
    agents: listOf(b.agents, parseAgent),
    isToolsNoteSent: b.isToolsNoteSent === true,
    nudgedFor: str(b.nudgedFor),
    pinsTold: str(b.pinsTold),
    rulesTold: str(b.rulesTold),
    updatedAt: isString(b.updatedAt) ? b.updatedAt : '',
  }
}

// True when the board holds nothing the person set: no name, background,
// goals, task order or plan they linked.
export function isBoardEmpty(board: BoardFile): boolean {
  return (
    board.name.trim() === '' &&
    board.background.trim() === '' &&
    board.goals.length === 0 &&
    board.order.length === 0 &&
    board.plan?.by !== 'person'
  )
}

const byId = (a: TaskRow, b: TaskRow): number => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id)

// The tasks in board order: ids in `order` first, as listed, then the rest by id.
export function orderedTasks(tasks: readonly TaskRow[], order: readonly string[]): TaskRow[] {
  const rank = new Map(order.map((id, i) => [id, i]))
  const known = tasks.filter(t => rank.has(t.id)).sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
  const rest = tasks.filter(t => !rank.has(t.id)).sort(byId)
  return [...known, ...rest]
}

const GROUPS: readonly TaskRow['status'][] = ['in_progress', 'pending', 'completed']

// The tasks as the pane draws them: in progress, then pending, then done, each
// group in board order.
export function displayOrder(tasks: readonly TaskRow[], order: readonly string[]): TaskRow[] {
  const all = orderedTasks(tasks, order)
  return GROUPS.flatMap(status => all.filter(t => t.status === status))
}

// Where a task stands in its group: 1-based, and the group's size.
export function placeInGroup(tasks: readonly TaskRow[], order: readonly string[], id: string): { at: number; of: number } {
  const task = tasks.find(t => t.id === id)
  const group = displayOrder(tasks, order).filter(t => t.status === task?.status)
  return { at: group.findIndex(t => t.id === id) + 1, of: group.length }
}

// The full new order after moving one task within its status group, so the
// move shows where the pane draws it. Ids of tasks that no longer exist drop out.
export function moveTask(tasks: readonly TaskRow[], order: readonly string[], id: string, how: Move): string[] {
  const shown = displayOrder(tasks, order)
  const status = shown.find(t => t.id === id)?.status
  return GROUPS.flatMap(group => {
    const ids = shown.filter(t => t.status === group).map(t => t.id)
    if (group !== status) return ids
    const at = ids.indexOf(id)
    ids.splice(at, 1)
    const to = how === 'top' ? 0 : how === 'up' ? Math.max(0, at - 1) : Math.min(ids.length, at + 1)
    ids.splice(to, 0, id)
    return ids
  })
}

export function moveGoal(goals: readonly Goal[], id: string, how: Move): Goal[] {
  const at = goals.findIndex(g => g.id === id)
  if (at === -1) return [...goals]
  const next = [...goals]
  const [goal] = next.splice(at, 1)
  const to = how === 'top' ? 0 : how === 'up' ? Math.max(0, at - 1) : Math.min(goals.length - 1, at + 1)
  next.splice(to, 0, goal as Goal)
  return next
}

export function newGoalId(goals: readonly Goal[]): string {
  const used = new Set(goals.map(g => g.id))
  let n = goals.length + 1
  while (used.has(`g${n}`)) n += 1
  return `g${n}`
}

// The open tasks' ids as the pane shows them, as Claude is told them.
export function openOrder(tasks: readonly TaskRow[], order: readonly string[]): string[] {
  return displayOrder(tasks, order)
    .filter(t => t.status !== 'completed')
    .map(t => `#${t.id}`)
}

export const openFindings = (board: BoardFile): Finding[] => board.findings.filter(f => f.status === 'open')

// What Claude saw when it happened rather than what the person set in the
// pane: whom the session waits on, the open findings, and the decision log.
// A board holding only this sends it once a compaction may have taken it.
export const hasTracked = (board: BoardFile, now = ''): boolean =>
  toldWaiting(board.messages, now).length > 0 ||
  openFindings(board).length > 0 ||
  board.decisions.some(d => d.status !== 'withdrawn' && d.movedTo === '') ||
  board.plan?.by === 'plan-mode'

// The sends Claude is told it waits on: the ones waitingOn finds, less those
// older than WAITING_TOLD_HOURS at `now` (an ISO time; '' keeps them all).
export function toldWaiting(messages: readonly MessageEntry[], now = ''): MessageEntry[] {
  const waiting = waitingOn(messages)
  if (now === '') return waiting
  // A time that does not parse gives NaN, which is not past the limit: kept.
  return waiting.filter(w => !(Date.parse(now) - Date.parse(w.at) > WAITING_TOLD_HOURS * 3_600_000))
}

// The first line of a text, cut to `kept` characters.
const shorten = (text: string, kept: number): string => {
  const line = firstLine(text.trim())
  return line.length > kept ? `${line.slice(0, kept)}…` : line
}

// A text on one line, cut to `kept` characters with a mark that it was cut. A
// `kept` that is not finite keeps the text whole, its lines too.
const brief = (text: string, kept: number): { text: string; isCut: boolean } => {
  if (!Number.isFinite(kept)) return { text: text.trim(), isCut: false }
  const line = text.trim().replace(/\s+/g, ' ')
  return line.length > kept ? { text: `${line.slice(0, Math.max(0, kept))}…`, isCut: true } : { text: line, isCut: false }
}

// A decision in short: its question, its answer and the person's words, each
// cut to what `kept` keeps. `isCut`: search_decisions with its id gives more.
// `isQuoted` puts the question and the answer in quotes, as change notes do.
export function decisionBrief(d: Decision, kept: { question: number; answer: number; words: number }, isQuoted = false): { text: string; isCut: boolean } {
  const say = (text: string): string => (isQuoted ? quote(text) : text)
  const question = brief(d.question, kept.question)
  const answer = brief(d.answer, kept.answer)
  const hasWords = d.words !== '' && d.words !== d.answer
  const words = brief(d.words, kept.words)
  const what = d.question !== '' ? `${say(question.text)} → ${say(answer.text)}` : say(answer.text)
  return {
    text: `${what}${hasWords ? `. Their words: ${quote(words.text)}` : ''}`,
    isCut: (d.question !== '' && question.isCut) || answer.isCut || (hasWords && words.isCut),
  }
}

// An earlier decision as the definition lists it: its id, date and short form.
const indexLine = (d: Decision): string => `${d.id} (${d.decidedAt.slice(0, 10)}): ${decisionBrief(d, BRIEF_KEPT).text}`

// The standing decisions from the one decided first to the one decided last;
// two decided at the same time keep their order in the log.
const byDecided = (standing: readonly Decision[]): Decision[] =>
  standing
    .map((d, at) => ({ d, at }))
    .sort((a, b) => a.d.decidedAt.localeCompare(b.d.decidedAt) || a.at - b.at)
    .map(x => x.d)

// How many characters lines take as one text, a line break after each.
const sizeOf = (lines: readonly string[]): number => lines.reduce((n, line) => n + line.length + 1, 0)

// What the definition says of the findings it does not list, and how to get them.
export const SEARCH_FINDINGS_LINE =
  '- mcp__project-board__search_findings finds findings by words, or gives one in full by its id (f12); load it with ToolSearch if you see only its name.'
export const CLOSE_FINDING_LINE = '- a finding you fixed, or found is not a bug, you close with mcp__project-board__close_finding'

// What the board says under the goals: the first goal not done is the one the
// session works on; while every open task of it waits, the next goal not done
// (the secondary); other work waits as a finding.
export const PRIMARY_RULE =
  'Work on the primary goal until it is done or it is moved. Add, split and reorder its tasks as the work needs.'
export const SECONDARY_RULE =
  'When every open task of the primary goal waits on the person or on something outside this session (a decision, CI, a review, a deploy, a subagent), work on the tasks of the secondary goal, and go back to the primary goal as soon as one of its tasks can go on.'
export const OTHER_WORK_RULE =
  'Other work is not started unless the person tells you to start it: a request from another session, a follow-up to a side question, something you noticed. Answer the question or the message in one reply, note the work with mcp__project-board__note_finding, and go on with the goals.'

// The version of the goal rules the definition states. A session told an older
// one (0.6.0 told one milestone and no secondary goal) is sent the definition
// again at its next turn. Change it with every change of those rules.
export const GOAL_RULES_VERSION = 'goals-3'

// Whether a session was told older goal rules than this board states: only
// while a goal is open, since only then does the definition carry them.
export const isRuleTellingOld = (board: BoardFile): boolean => primaryGoal(board.goals) !== undefined && board.rulesTold !== GOAL_RULES_VERSION

// The rule under the goals: the secondary part only while there is a secondary goal.
export const goalsRule = (hasSecondary: boolean): string =>
  [PRIMARY_RULE, ...(hasSecondary ? [SECONDARY_RULE] : []), OTHER_WORK_RULE].join(' ')

const decisionLine = (d: Decision): string => {
  const what = d.question !== '' ? `${d.question} → ${d.answer}` : d.answer
  return `${d.id} (${d.decidedAt.slice(0, 10)}): ${what}${d.words !== '' ? `. Their words: ${quote(d.words)}` : ''}`
}

// The full definition: sent at the first turn that has one, and again when a
// compaction dropped the row that carried it. It keeps to DEFINITION_BUDGET
// characters where it can: what must stay is always told (the person's name,
// background, goals and their rules, plan, task order and pins; what waits on
// the person; the high findings), and the newest decisions and the other open
// findings fill what is left. The rest is counted, with the search for it.
// `unpinned`: pins Claude was told of that no longer stand, named so an
// earlier note is not taken as still true.
// `told.now`: the time, to leave out sends older than WAITING_TOLD_HOURS ('' or
// none keeps them all). `told.decisionsInFull`: how many of the newest standing
// decisions are always told: in full while they fit, else in short; the
// earlier ones in short while they fit. `told.budget`: the size it keeps to.
export function definitionText(
  board: BoardFile,
  tasks: readonly TaskRow[],
  pins: readonly PinRow[] = [],
  repo = '',
  unpinned: readonly PinRow[] = [],
  told: { now?: string; decisionsInFull?: number; budget?: number } = {},
): string {
  const head = [
    isBoardEmpty(board)
      ? 'Project board of this session, from the project-board pane.'
      : 'Project board of this session. The person keeps it in the project-board pane: their standing definition of the work, to follow alongside their prompts.',
  ]
  if (board.name.trim() !== '') head.push(`Name: ${board.name.trim()}`)
  if (board.background.trim() !== '') head.push('Background:', board.background.trim())
  if (board.goals.length > 0) {
    head.push('Goals:')
    for (const goal of board.goals) head.push(`- [${goal.isDone ? 'x' : ' '}] ${goal.id}: ${goal.text}`)
    const primary = primaryGoal(board.goals)
    if (primary) {
      const secondary = secondaryGoal(board.goals)
      // By id: the list above gives each goal's words.
      head.push(`Primary goal (the first goal not done): ${primary.id}`)
      if (secondary) head.push(`Secondary goal (the next goal not done; its tasks while every open task of the primary waits): ${secondary.id}`)
      head.push(goalsRule(secondary !== undefined), GOAL_TAG_RULE)
      const untagged = untaggedLine(tasks, board.goals)
      if (untagged !== null) head.push(untagged)
    }
  }
  if (board.plan?.by === 'person') head.push(`Plan: ${board.plan.path} (the person keeps it under the goals; read it for the steps and follow it)`)
  if (board.order.length > 0) {
    const open = openOrder(tasks, board.order)
    if (open.length > 0) head.push(`Task order the person set (top first, work in this order): ${open.join(', ')}`)
  }

  const pinLines: string[] = []
  if (pins.length > 0 || unpinned.length > 0) {
    pinLines.push(`The person's pinned project decisions for ${repo} (shared by every session of the project; follow them, and ask before going against one):`)
    for (const pin of pins) pinLines.push(`- ${pin.line}`)
    for (const gone of unpinned) pinLines.push(`- no longer pinned or withdrawn: ${gone.id} (${gone.line})`)
  }

  const waiting = toldWaiting(board.messages, told.now ?? '')
  const findings = openFindings(board)
  const high = findings.filter(f => f.severity === 'high')
  const others = findings.filter(f => f.severity !== 'high')
  const unconfirmed = board.decisions.filter(toConfirm)
  const asked = board.decisions.filter(d => d.status === 'open')
  const planModeFile = board.plan?.by === 'plan-mode' ? board.plan.path : ''
  const isTracking = waiting.length > 0 || findings.length > 0 || unconfirmed.length > 0 || asked.length > 0 || planModeFile !== ''
  const standing = byDecided(board.decisions.filter(isStanding))
  const decisionsHeader =
    standing.length === 0
      ? []
      : [
          "The person's decisions in this session (their decision log, the record; follow them, and ask before going against one):",
          `- ${standing.length} decision${standing.length === 1 ? '' : 's'} in the log; the newest are below. Search the log by words (mcp__project-board__search_decisions) before you ask the person to decide something, and before you act where they may have decided; search by an id (d12) gives that decision in full, with its options.`,
        ]
  const othersCountLine = (left: number): string[] => {
    if (left === 0) return []
    const unlisted = others.slice(0, left)
    const medium = unlisted.filter(f => f.severity === 'medium').length
    const low = unlisted.length - medium
    const parts = [...(medium > 0 ? [`${medium} medium`] : []), ...(low > 0 ? [`${low} low`] : [])]
    return [`- ${left} more open finding${left === 1 ? '' : 's'} (${parts.join(', ')}), not listed here.`]
  }
  const findingsTail = findings.length > 0 ? [SEARCH_FINDINGS_LINE, CLOSE_FINDING_LINE] : []
  const tracked = [
    ...(planModeFile !== '' ? [`- the plan file plan mode wrote: ${planModeFile}`] : []),
    ...waiting.map(w => `- waiting on a reply from ${w.peer} to the message sent ${w.at}: ${quote(shorten(w.text, WAITING_TEXT_KEPT))}`),
    ...high.map(f => `- open finding ${f.id} (high): ${f.title}${f.location !== '' ? ` at ${f.location}` : ''}`),
  ]
  const blockers = [
    ...unconfirmed.map(d => `- decision ${d.id}, recorded by Claude, not yet confirmed by the person: ${decisionBrief(d, BRIEF_KEPT).text}`),
    ...asked.map(d => `- decision ${d.id} waits for the person: ${brief(d.question, BLOCKER_QUESTION_KEPT).text} (options: ${d.options.map(o => o.label).join('; ')})`),
  ]
  const trackedHeader = isTracking ? ["Tracked by the board from this conversation (not the person's words):"] : []
  const footer = 'A later "Project board change" note says what the person changed.'

  // What is always told, with the count of the findings as if none were listed.
  const fixed = sizeOf([...head, ...decisionsHeader, ...pinLines, ...trackedHeader, ...tracked, ...othersCountLine(others.length), ...findingsTail, ...blockers, footer])
  const room = Math.max(0, (told.budget ?? DEFINITION_BUDGET) - fixed)

  // The newest of the other open findings, by id and title, while they fit:
  // first in up to half the room, then in what the decisions leave.
  const findingLine = (f: Finding): string => `- open finding ${f.id} (${f.severity}): ${brief(f.title, FINDING_TITLE_KEPT).text}`
  const newestOthers = [...others].reverse()
  const listedFindings = new Set<string>()
  let findingsUsed = 0
  const fillFindings = (limit: number): void => {
    for (const f of newestOthers.slice(listedFindings.size)) {
      const size = findingLine(f).length + 1
      if (findingsUsed + size > limit) return
      listedFindings.add(f.id)
      findingsUsed += size
    }
  }
  fillFindings(Math.floor(room / 2))

  // The newest decisions: the first `inFull` always, in full while they fit,
  // the earlier ones in short while they fit, in the room the findings left.
  const inFull = Math.max(0, Math.floor(told.decisionsInFull ?? DECISIONS_IN_FULL))
  const decisionRoom = room - findingsUsed
  const decisionLines = new Map<string, string>()
  let used = 0
  let isFullLeft = true
  for (const [n, d] of [...standing].reverse().entries()) {
    const full = `- ${decisionLine(d)}`
    const short = `- ${indexLine(d)}`
    const isAlways = n < inFull
    // Once one goes in short, the older ones do too: the newest say the most.
    const isFull = isAlways && isFullLeft && used + full.length + 1 <= decisionRoom
    if (!isFull) isFullLeft = false
    const line = isFull ? full : short
    if (!isAlways && used + line.length + 1 > decisionRoom) break
    decisionLines.set(d.id, line)
    used += line.length + 1
  }
  fillFindings(room - used)

  const lines = [...head]
  if (standing.length > 0) {
    // Every decision told in full: the log has nothing more to give, so no line about searching it.
    const isAllFull = standing.every(d => decisionLines.get(d.id) === `- ${decisionLine(d)}`)
    lines.push(...(isAllFull ? decisionsHeader.slice(0, 1) : decisionsHeader), ...standing.flatMap(d => decisionLines.get(d.id) ?? []))
  }
  lines.push(...pinLines)
  if (isTracking) {
    const listed = others.filter(f => listedFindings.has(f.id))
    lines.push(
      ...trackedHeader,
      ...tracked,
      ...listed.map(findingLine),
      ...othersCountLine(others.length - listed.length),
      ...findingsTail,
      ...blockers,
    )
  }
  lines.push(footer)
  return lines.join('\n')
}

// Sent once a session: a tool Claude Code first gave a thread as a bare name
// behind ToolSearch stays so until a compaction or a new thread, so the
// session would not know what the board's tools are for.
// How the board asks Claude to keep the task list: done work marked
// completed, never deleted (decision d13: only the person deletes tasks).
export const TASK_RULE =
  'Keep the task list current: mark a task completed with TaskUpdate as soon as its work is done (its PR merged, its step finished), and keep it open while work is left. Never delete a task: a finished one stays on the list as completed, and only the person deletes tasks, in the board pane. When you mark a task completed, cut its description to one line (what was done, and its PR or commit): Claude Code sends every task with its description again in each task reminder.'

// What the board answers Claude's TaskUpdate to `deleted` (decision d13).
export const DELETE_REFUSAL =
  'The project board does not let Claude delete tasks: only the person deletes them, in the board pane. If the work of this task is done, mark it completed (TaskUpdate, status completed). If it is a duplicate or no longer needed, mark it completed and say so in its subject. If work is left, keep it open and change its subject to say what is left.'

export const TOOLS_NOTE =
  "This session's project board gives you two tools. If you see only their names, load them with ToolSearch (select:mcp__project-board__log_decision,mcp__project-board__note_finding). Before you ask the person to decide something, search the log with mcp__project-board__search_decisions: they may have decided it. mcp__project-board__log_decision is the session's decision log: every time you ask the person to decide something, blocking or not, post it there too (the question, the options with what each does, your recommendation) and name its id in your chat question; when the person answers in chat, record the answer against that id with their exact words as `quote`. Answers given through AskUserQuestion are logged by the board itself. mcp__project-board__note_finding notes a bug or problem outside the current task, to fix later, without stopping your work; mcp__project-board__close_finding closes one once it is fixed (name the PR or commit) or found not to be a bug. mcp__project-board__search_findings finds findings by words, or gives one in full by its id (f12): the board lists only some of them. " + TASK_RULE

// The open tasks as one string: a nudge is sent once for each set of them.
export const openTasksSignature = (tasks: readonly TaskRow[]): string =>
  tasks
    .filter(t => t.status !== 'completed')
    .map(t => `${t.id}:${t.status}`)
    .sort()
    .join(',')

// What the board says to a session that has sat idle with open tasks: the
// board's own prompt, not the person's words. With a primary and a secondary
// goal open, it lists the primary's open tasks first, then the secondary's,
// then the rest, and names the order: the primary's, then the secondary's
// while the primary's wait.
export function nudgeText(minutes: number, tasks: readonly TaskRow[], order: readonly string[], goals: readonly Goal[] = []): string {
  const primary = primaryGoal(goals)
  const secondary = secondaryGoal(goals)
  const shown = displayOrder(tasks, order).filter(t => t.status !== 'completed')
  const rank = (t: TaskRow): number => {
    if (!primary || !secondary) return 0
    const tag = readTag(t.subject, goals)
    return tag.kind === 'goal' && tag.id === primary.id ? 0 : tag.kind === 'goal' && tag.id === secondary.id ? 1 : 2
  }
  // Each group keeps the person's order (a stable sort).
  const open = [...shown].sort((a, b) => rank(a) - rank(b))
  const goOn =
    primary && secondary
      ? `Go on with them now: the tasks of the primary goal ${primary.id} first. When every open ${primary.id} task waits on the person or on something outside this session (a decision, CI, a review, a deploy, a subagent), work on the tasks of the secondary goal ${secondary.id}, and go back to ${primary.id} as soon as one of its tasks can go on. Start subagents in the background for work that can run on its own, and keep going here meanwhile. If every open task waits on the person or on something outside this session, say so in one line and stop.`
      : 'Go on with them now. Start subagents in the background for work that can run on its own, and keep going here meanwhile. Leave a task that waits on the person (a decision, an answer, a deploy) and work on the others. If every open task waits on the person or on something outside this session, say so in one line and stop.'
  return [
    `The project board: this session has been idle for ${minutes} minutes, with no turn and no subagent running, and ${open.length} task${open.length === 1 ? ' is' : 's are'} still open:`,
    ...open.map(t => `- #${t.id} [${t.status === 'in_progress' ? 'in progress' : 'pending'}] ${t.subject}`),
    goOn,
    TASK_RULE,
  ].join('\n')
}

export function deltaText(changes: readonly PendingChange[]): string {
  const person = changes.filter(c => c.by !== 'coordinator')
  const coordinator = changes.filter(c => c.by === 'coordinator')
  return [
    ...(person.length > 0 ? ['Project board change by the person, in the project-board pane:', ...person.map(c => `- ${c.text}`)] : []),
    ...(coordinator.length > 0 ? [COORDINATOR_HEADER, ...coordinator.map(c => `- ${c.text}`)] : []),
  ].join('\n')
}

// Adds a change; one with the same key replaces the earlier one in its place.
export function addChange(changes: readonly PendingChange[], change: PendingChange): PendingChange[] {
  return [...changes.filter(c => c.key !== change.key), change]
}

// Drops the changes that were sent, keeping any that arrived meanwhile.
export function dropSent(changes: readonly PendingChange[], sent: readonly PendingChange[]): PendingChange[] {
  return changes.filter(c => !sent.some(s => s.key === c.key && s.text === c.text))
}

export const quote = (text: string): string => JSON.stringify(text)

export const firstLine = (text: string): string => text.split('\n', 1)[0] ?? ''

// An open task that names PR `number`: `#6412` or `/pull/6412`, not `#64120`.
export const namesPr = (task: TaskRow, number: number): boolean =>
  new RegExp(`(?:#|/pull/)${number}(?!\\d)`).test(`${task.subject}\n${task.description}`)

// What the board says after PRs were merged: the open tasks that name them,
// or else (`orInProgress`, for a merge that just ran) the tasks in progress,
// and what to do with them. Null when no task is listed.
export function mergeNote(prs: readonly { number: number; title: string }[], tasks: readonly TaskRow[], order: readonly string[], orInProgress: boolean): string | null {
  if (prs.length === 0) return null
  const open = displayOrder(tasks, order).filter(t => t.status !== 'completed')
  const named = open.filter(t => prs.some(pr => namesPr(t, pr.number)))
  const listed = named.length > 0 || !orInProgress ? named : open.filter(t => t.status === 'in_progress')
  if (listed.length === 0) return null
  const which = prs.map(pr => `#${pr.number}${pr.title === '' ? '' : ` (${quote(pr.title)})`}`).join(', ')
  return [
    `The project board: PR${prs.length === 1 ? '' : 's'} ${which} ${prs.length === 1 ? 'was' : 'were'} merged. ${named.length > 0 ? `Open tasks that name ${prs.length === 1 ? 'it' : 'them'}:` : `No open task names ${prs.length === 1 ? 'it' : 'them'}; the tasks in progress are:`}`,
    ...listed.map(t => `- #${t.id} [${t.status === 'in_progress' ? 'in progress' : 'pending'}] ${t.subject}`),
    'Mark each one whose work is done completed now (TaskUpdate, status completed). A task with work left stays open: change its subject to say what is left. Never delete a task: a finished one stays on the list as completed.',
  ].join('\n')
}
