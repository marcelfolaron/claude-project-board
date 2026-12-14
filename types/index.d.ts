// The project-board contract: the values the mod keeps in $.state, and the
// board file it keeps per session.

export type TaskStatus = 'pending' | 'in_progress' | 'completed'

// Whether the model has the task tools (TaskCreate in `$.tool.list()`), and what
// the Tasks tab's Turn on button did.
export type TaskTools = {
  // unknown: not read yet, or the read failed (no notice); on; off; checking:
  // the button set the variable and the board reads the tools again; restart:
  // the variable is set and the tools are still missing; manual: the board
  // could not set it.
  state: 'unknown' | 'on' | 'off' | 'checking' | 'restart' | 'manual'
  // The settings file the button writes.
  path: string
  // Why the board could not write it (manual).
  reason: string
}

// One task as the engine keeps it in <configDir>/tasks/<sessionId>/<id>.json.
export type TaskRow = {
  id: string
  subject: string
  description: string
  activeForm: string
  status: TaskStatus
  blocks: string[]
  blockedBy: string[]
}

// `by`: 'claude' for a goal Claude added with its add_goal tool; the person's own carry none.
export type Goal = { id: string; text: string; isDone: boolean; by?: 'claude' }

// One message between this session and another session, as the board logs it.
// Only logged: the board never holds or consumes a delivery.
export type MessageEntry = {
  // The row's uuid for one received, the SendMessage call's tool_use_id for one
  // Claude sent, `pane-<ms>` for one the person sent from the pane.
  id: string
  dir: 'in' | 'out'
  // The other session's name: the envelope's `from-name`, or the `to` a send named.
  peer: string
  // The other session's address (`uds:/…`, `bridge:…`) when one was given.
  address: string
  // The first 500 characters; the full text is in the transcript.
  text: string
  // When the board saw it (received rows carry no time of their own).
  at: string
  // Received: the person marked it handled. Sent: the person stopped waiting.
  isHandled: boolean
}

export type ChecksSummary = { pass: number; fail: number; pending: number }

// A pull request this session opened or the person added, with its last status.
export type PrEntry = {
  url: string
  repo: string
  number: number
  title: string
  // OPEN, MERGED or CLOSED as `gh` says; '' before the first read.
  state: string
  isDraft: boolean
  // APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or '' as `gh` says.
  reviewDecision: string
  checks: ChecksSummary
  // The `### ` line of the newest review that starts with the Codex marker.
  verdict: string
  checkedAt: string
  // Why the last read failed; '' when it went through.
  error: string
  // The subagent whose `gh pr create` opened it; '' for the main conversation
  // or a PR the person added.
  agentId: string
}

// A subagent of this session, as the board saw its Agent call and the engine
// listed it. The engine drops a finished agent from its list after a while;
// the board keeps the record.
export type AgentEntry = {
  id: string
  // The agent that spawned it; '' for the main conversation.
  parentId: string
  description: string
  // The subagent type (general-purpose, Explore, …).
  type: string
  model: string
  effort: string
  // worktree or remote, as the call asked; '' for neither.
  isolation: string
  isBackground: boolean
  // What SendMessage addresses it by; '' for none.
  name: string
  // pending, running, waiting, idle, paused, completed, failed, killed; ended
  // when it left the engine's list with no outcome seen; '' while unknown.
  status: string
  startedAt: string
  tokens: number
  cwd: string
  seenAt: string
  // True once the board read its conversation after it stopped running.
  isRead: boolean
}

// What the Subagents tab shows for one agent on request: its Agent call's
// prompt and final report, read from the conversation that spawned it.
export type AgentDetail = { id: string; prompt: string; report: string; isFound: boolean }

export type Severity = 'low' | 'medium' | 'high'

// A bug or problem noted for later, by Claude (note_finding) or the person.
export type Finding = {
  id: string
  title: string
  detail: string
  location: string
  severity: Severity
  // fixed and dismissed are closed: fixed by a change, or not a bug.
  status: 'open' | 'tasked' | 'fixed' | 'dismissed'
  // The task it became.
  taskId: string | null
  by: 'claude' | 'person'
  at: string
  // Who closed it: Claude (close_finding), the person (the pane), or its task
  // being completed; '' while it is open or tasked.
  closedBy: '' | 'claude' | 'person' | 'task'
  // Why it closed: the PR or commit that fixed it, why it is not a bug, or the
  // task that was completed; '' while it is open or tasked.
  closeNote: string
  closedAt: string
}

export type DecisionOption = { label: string; effect: string }

// One entry of the session's decision log, the record of what the person
// decided: the log is the record, one log per session.
export type Decision = {
  // d1, d2, … in the order logged.
  id: string
  // For an AskUserQuestion answer: `<tool_use_id>#<question index>`, so a row
  // read twice logs it once; '' otherwise.
  sourceId: string
  // '' for a decision the person wrote straight into the log.
  question: string
  options: DecisionOption[]
  // The option Claude recommended; '' for none.
  recommendation: string
  status: 'open' | 'decided' | 'withdrawn'
  answer: string
  // The person's own words with it: a question's notes, the quote Claude
  // recorded, what the person typed beside a pick.
  words: string
  // question: answered through AskUserQuestion; claude: recorded or asked by
  // Claude through log_decision; person: written in the pane.
  by: 'question' | 'claude' | 'person'
  // False for a decision Claude recorded from the person's words until the
  // person confirms it.
  isConfirmed: boolean
  at: string
  decidedAt: string
  // The project decision it became when the person moved it to the project
  // log ('' while it is the session's): kept, so its question is not logged again.
  movedTo: string
}

// A decision in the project log: one log per repository (its git common
// folder), shared by every session and worktree of it, kept in the plugin's
// store. Only decisions the person confirmed are in it.
export type ProjectDecision = {
  // p1, p2, … in the order logged.
  id: string
  question: string
  options: DecisionOption[]
  recommendation: string
  answer: string
  words: string
  by: 'question' | 'claude' | 'person'
  status: 'decided' | 'withdrawn'
  // Pinned decisions go to Claude in every session of the project.
  isPinned: boolean
  // The session it came from, by its board name or id.
  fromSession: string
  sourceId: string
  at: string
  decidedAt: string
}

// The project log as this session last read it, for the pane; `error` says
// why it could not be read ('' when it was).
export type ProjectLog = { key: string; repo: string; decisions: ProjectDecision[]; error: string }

// The session's plan, shown under the goals on the Project tab: the file plan
// mode wrote (found in the conversation), or a markdown file the person linked.
export type PlanLink = { path: string; by: 'plan-mode' | 'person' }

// The plan file as last read, for the pane: its text and the time it was
// changed, so a save can refuse when the file changed since.
export type PlanText = { path: string; text: string; mtimeMs: number; error: string }

// <configDir>/plugins/data/project-board/<sessionId>.json: one writer (this
// session), the truth across reloads, resumes and accounts. Version 1 files are
// read and upgraded; a later version is declined and left as it is.
export type BoardFile = {
  version: 2
  sessionId: string
  name: string
  background: string
  goals: Goal[]
  // Task ids, top first. Ids not in it follow in id order.
  order: string[]
  // The id `$.session.append` answered for the last full definition row.
  definitionRow: string | null
  messages: MessageEntry[]
  prs: PrEntry[]
  findings: Finding[]
  decisions: Decision[]
  plan: PlanLink | null
  agents: AgentEntry[]
  // True once Claude was told, in this session, what the board's tools are for.
  isToolsNoteSent: boolean
  // The open tasks (ids and statuses) the last idle nudge named: no second
  // nudge while they stand unchanged.
  nudgedFor: string
  // The pinned project decisions Claude was last told of, as JSON of
  // `{ id, line }` rows; '' when it was told none or the definition that
  // carried them is gone.
  pinsTold: string
  // The version of the goal rules the last definition carried
  // (GOAL_RULES_VERSION); '' for one sent before 0.7.0. While a goal is open,
  // an older one makes the next turn send the definition again.
  rulesTold: string
  updatedAt: string
}

// One change the person made in the pane, or the coordinator through the board
// CLI (`by`), waiting to go to Claude. A later change with the same key replaces it.
export type PendingChange = {
  key: string
  text: string
  /** Set on a change the board CLI asked for: Claude reads it under the coordinator's header. */
  by?: 'coordinator'
}

// A session or agent ListAgents listed.
export type Peer = { name: string; ref: string; kind: string; status: string }

// What the session's main loop is doing: 'busy' from a turn's start to its end,
// 'idle' after it and at its process's start, 'unknown' before that start was noted.
export type TurnState = 'busy' | 'idle' | 'unknown'

export type Tab = 'tasks' | 'project' | 'messages' | 'prs' | 'bugs' | 'decisions' | 'agents'

export type View = {
  tab: Tab
  // The task whose editor shows; null for the list.
  taskId: string | null
  // The goal whose editor shows; null for the goal list.
  goalId: string | null
  // The message whose detail shows; null for the lists.
  messageId: string | null
  // The session a new message is written to; null when none.
  composeTo: string | null
  // The PR whose detail shows.
  prUrl: string | null
  // The finding whose editor shows.
  findingId: string | null
  // The decision whose detail shows.
  decisionId: string | null
  // The page of decided entries shown, 0 the newest.
  decisionPage: number
  // The Project tab shows the plan's editor instead of the tab.
  isEditingPlan: boolean
  // The subagent whose detail shows.
  agentId: string | null
  // The page of finished subagents shown, 0 the newest.
  agentPage: number
  // The project decision whose detail shows.
  projectDecisionId: string | null
  // The page of project decisions shown, 0 the newest.
  projectPage: number
  // The task waiting for a second press on Delete.
  confirmDelete: string | null
  showDone: boolean
  // Handled messages, sent messages, dismissed or tasked findings, closed PRs.
  showHandled: boolean
  // The last refusal or failure, shown at the top of the pane until the next
  // action goes through.
  notice: string
  // What holds for the whole load (a board file this version does not read).
  warning: string
}

declare module 'claude-code' {
  interface PluginState {
    'project-board': {
      board: Shaped<BoardFile>
      tasks: Shaped<TaskRow[]>
      view: Shaped<View>
      pending: Shaped<PendingChange[]>
      peers: Shaped<Peer[]>
      // The newest conversation row the board has read; the next read starts after it.
      rowsSeen: Shaped<string | null>
      // The plan file's text as last read.
      planText: Shaped<PlanText | null>
      // The newest row read of each subagent's own conversation, by agent id.
      agentRows: Shaped<Record<string, string>>
      // The subagent detail last asked for.
      agentDetail: Shaped<AgentDetail | null>
      // The project decision log as last read.
      projectLog: Shaped<ProjectLog | null>
      // True while the person wants the pane: set when it opens at their ask or
      // is placed, cleared when they close it by hand. Survives a reload, which
      // closes every plugin's pane.
      paneWanted: Shaped<boolean>
      // What the main loop is doing; kept here so a reload mid-turn keeps it.
      turnState: Shaped<TurnState>
      // Whether the model has the task tools.
      taskTools: Shaped<TaskTools>
    }
  }
}
