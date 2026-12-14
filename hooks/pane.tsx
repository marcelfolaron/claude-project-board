// The pane's tree. It gets the surface's element table, plain data and
// callbacks; it never gets `$` (the hooks in register.tsx do the work).
//
// The look follows the Quota pane beside it: dim labels, a `█░` bar in color,
// plain buttons; and the engine's own task list: ■ in progress, □ pending, ✓ done.
import type { Color, ElementTable, RenderChildren } from 'claude-code'

import type { AgentDetail, BoardFile, Goal, Peer, PlanText, ProjectLog, TaskRow, TaskStatus, TaskTools, View } from '../types'
import type { Move } from './board'
import { TASK_TOOLS_ENV, TASK_TOOLS_LINE } from './tasktools'
import { waitingOn } from './messages'
import { composeView, messageDetail, messagesView } from './pane-messages'
import { agentDetail, agentsView } from './pane-agents'
import { isLive } from './agents'
import { decisionDetail, decisionsView, projectDecisionDetail } from './pane-decisions'
import { planEditor, planSection } from './pane-plan'
import { bugsView, findingEditor, prDetail, prsView } from './pane-work'
import { toConfirm } from './decisions'
import { isOpenPr } from './prs'
import { STATUS_GLYPH, STATUS_LABEL } from './tasks'
import { countsByTag, goalRole, summaryLine, tasksOf } from './goals'

export type PaneModel = {
  board: BoardFile
  // Every live task, in board order.
  tasks: readonly TaskRow[]
  // Where a task stands in its status group.
  place: (id: string) => { at: number; of: number }
  view: View
  // The text a field holds: what the person typed and has not submitted, or
  // the stored value.
  draft: (key: string, stored: string) => string
  // Cells across the pane's body (the Pane's `bodyColumns`).
  columns: number
  // The terminal draws the bar and the rule as text; other surfaces their own.
  isTerminal: boolean
  // The sessions ListAgents listed when the Messages tab last asked.
  peers: readonly Peer[]
  // The rows of the pane's room (the Pane's `scroll.bodyRows`): a page of
  // decisions is what fits.
  rows: number
  // The plan file as last read.
  planText: PlanText | null
  // The subagent detail last read.
  agentDetail: AgentDetail | null
  // The project decision log as last read.
  projectLog: ProjectLog | null
  // Whether the model has the task tools.
  taskTools: TaskTools
}

export type PaneActions = {
  draft: (key: string, text: string) => void
  tab: (tab: View['tab']) => void
  openTask: (id: string) => void
  back: () => void
  addTask: (subject: string) => void
  setSubject: (id: string, subject: string) => void
  setDescription: (id: string, description: string) => void
  setStatus: (id: string, status: TaskStatus) => void
  moveTask: (id: string, how: Move) => void
  askDelete: (id: string) => void
  deleteTask: (id: string) => void
  cancelDelete: () => void
  toggleDone: () => void
  turnOnTaskTools: () => void
  setName: (name: string) => void
  setBackground: (background: string) => void
  addGoal: (text: string) => void
  openGoal: (id: string) => void
  setGoalText: (id: string, text: string) => void
  toggleGoal: (id: string) => void
  moveGoal: (id: string, how: Move) => void
  deleteGoal: (id: string) => void
  openMessage: (id: string) => void
  closeMessage: () => void
  toggleHandled: () => void
  markHandled: (id: string) => void
  askClaude: (id: string) => void
  reply: (id: string, text: string) => void
  compose: (to: string) => void
  sendNew: (to: string, text: string) => void
  refreshMessages: () => void
  addPr: (text: string) => void
  openPr: (url: string) => void
  closePr: () => void
  refreshPr: (url: string) => void
  refreshPrs: () => void
  removePr: (url: string) => void
  addFinding: (title: string) => void
  openFinding: (id: string) => void
  closeFinding: () => void
  setFinding: (id: string, field: 'title' | 'detail' | 'location' | 'severity', value: string) => void
  findingToTask: (id: string) => void
  toggleFinding: (id: string) => void
  addDecision: (text: string) => void
  openDecision: (id: string) => void
  closeDecision: () => void
  decide: (id: string, answer: string) => void
  decideOther: (id: string, text: string) => void
  confirmDecision: (id: string) => void
  reopenDecision: (id: string) => void
  withdrawDecision: (id: string) => void
  decisionPage: (page: number) => void
  linkPlan: (path: string) => void
  editPlan: () => void
  closePlan: () => void
  reloadPlan: () => void
  unlinkPlan: () => void
  savePlan: (text: string) => void
  openAgent: (id: string) => void
  closeAgent: () => void
  agentPage: (page: number) => void
  messageAgent: (id: string, text: string) => void
  refreshAgents: () => void
  moveToProject: (id: string) => void
  addProjectDecision: (text: string) => void
  openProjectDecision: (id: string) => void
  closeProjectDecision: () => void
  pinProject: (id: string, isPinned: boolean) => void
  withdrawProject: (id: string, isWithdrawn: boolean) => void
  projectPage: (page: number) => void
}

const STATUS_OPTIONS = (['pending', 'in_progress', 'completed'] as const).map(value => ({
  value,
  label: STATUS_LABEL[value],
}))

const STATUS_COLOR: Record<TaskStatus, Color | undefined> = {
  in_progress: 'claude',
  pending: undefined,
  completed: 'success',
}

const ids = (list: readonly string[]): string => list.map(id => `#${id}`).join(', ')

export function boardPane(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text } = E
  const selected = m.view.taskId === null ? undefined : m.tasks.find(t => t.id === m.view.taskId)
  const goal = m.view.goalId === null ? undefined : m.board.goals.find(g => g.id === m.view.goalId)
  const message = m.view.messageId === null ? undefined : m.board.messages.find(x => x.id === m.view.messageId)
  let body
  if (m.view.tab === 'project') body = goal ? goalEditor(E, m, act, goal) : m.view.isEditingPlan ? planEditor(E, m, act) : projectView(E, m, act)
  else if (m.view.tab === 'messages') {
    if (message) body = messageDetail(E, m, act, message)
    else if (m.view.composeTo !== null) body = composeView(E, m, act, m.view.composeTo)
    else body = messagesView(E, m, act)
  } else if (m.view.tab === 'prs') {
    const pr = m.view.prUrl === null ? undefined : m.board.prs.find(x => x.url === m.view.prUrl)
    body = pr ? prDetail(E, act, pr) : prsView(E, m, act)
  } else if (m.view.tab === 'bugs') {
    const finding = m.view.findingId === null ? undefined : m.board.findings.find(x => x.id === m.view.findingId)
    body = finding ? findingEditor(E, m, act, finding) : bugsView(E, m, act)
  } else if (m.view.tab === 'decisions') {
    const decision = m.view.decisionId === null ? undefined : m.board.decisions.find(x => x.id === m.view.decisionId)
    const projectDecision = m.view.projectDecisionId === null ? undefined : m.projectLog?.decisions.find(x => x.id === m.view.projectDecisionId)
    if (projectDecision) body = projectDecisionDetail(E, m, act, projectDecision)
    else body = decision ? decisionDetail(E, m, act, decision) : decisionsView(E, m, act)
  } else if (m.view.tab === 'agents') {
    const agent = m.view.agentId === null ? undefined : m.board.agents.find(x => x.id === m.view.agentId)
    body = agent ? agentDetail(E, m, act, agent) : agentsView(E, m, act)
  } else body = selected ? taskEditor(E, m, act, selected) : taskList(E, m, act)

  return (
    <Box flexDirection="column">
      {header(E, m)}
      {tabs(E, m, act)}
      {m.view.warning !== '' ? <Text color="warning">{`⚠ ${m.view.warning}`}</Text> : null}
      {m.view.notice !== '' ? <Text color="error">{`✕ ${m.view.notice}`}</Text> : null}
      <Box flexDirection="column" marginTop={1}>
        {body}
      </Box>
    </Box>
  )
}

// The project's name, and how many tasks are done as a bar, under a rule that
// parts the board from the engine's row of pane tabs above it.
function header(E: ElementTable, m: PaneModel) {
  const { Box, Text, Progress } = E
  const name = m.board.name.trim()
  const done = m.tasks.filter(t => t.status === 'completed').length
  const total = m.tasks.length
  const count = `${done} of ${total} done`
  let progress = null
  if (total > 0 && m.isTerminal) {
    const width = Math.max(0, m.columns - count.length - 1)
    const filled = Math.round((done / total) * width)
    progress = (
      <Text>
        <Text color="success">{'█'.repeat(filled)}</Text>
        <Text dimColor>{`${'░'.repeat(width - filled)} ${count}`}</Text>
      </Text>
    )
  } else if (total > 0) {
    progress = <Progress label="Tasks done" value={done} max={total} valueText={count} color="success" />
  }

  return (
    <Box flexDirection="column" marginBottom={1}>
      {m.isTerminal ? <Text dimColor>{'─'.repeat(Math.max(0, m.columns))}</Text> : null}
      <Box flexDirection="column" marginTop={1}>
        {name !== '' ? (
          <Text bold color="claude" wrap="truncate-end">
            {name}
          </Text>
        ) : (
          <Text dimColor italic>
            No project name yet: set one on the Project tab
          </Text>
        )}
        {progress}
      </Box>
    </Box>
  )
}

function tabs(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button } = E
  const open = m.tasks.filter(t => t.status !== 'completed').length
  const goalsDone = m.board.goals.filter(g => g.isDone).length
  const unread = m.board.messages.filter(x => x.dir === 'in' && !x.isHandled).length
  const waiting = waitingOn(m.board.messages).length
  const openPrs = m.board.prs.filter(isOpenPr).length
  const openFindings = m.board.findings.filter(f => f.status === 'open').length
  const runningAgents = m.board.agents.filter(a => isLive(a.status)).length
  const forPerson = m.board.decisions.filter(d => d.status === 'open' || toConfirm(d)).length
  const messageCount = [unread > 0 ? String(unread) : '', waiting > 0 ? `⧗${waiting}` : ''].filter(x => x !== '').join(' ')
  const tab = (id: View['tab'], label: string, count: string) => {
    const isActive = m.view.tab === id
    return (
      <Button key={`tab-${id}`} label={label} plain onPress={() => act.tab(id)}>
        <Text bold={isActive} underline={isActive} color={isActive ? 'claude' : undefined} dimColor={!isActive}>
          {label}
        </Text>
        <Text dimColor>{count === '' ? '' : ` ${count}`}</Text>
      </Button>
    )
  }

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
        {tab('tasks', 'Tasks', open > 0 ? String(open) : '')}
        {tab('project', 'Project', m.board.goals.length > 0 ? `${goalsDone}/${m.board.goals.length}` : '')}
        {tab('messages', 'Messages', messageCount)}
        {tab('prs', 'PRs', openPrs > 0 ? String(openPrs) : '')}
        {tab('bugs', 'Bugs', openFindings > 0 ? String(openFindings) : '')}
        {tab('decisions', 'Decisions', forPerson > 0 ? `?${forPerson}` : '')}
        {tab('agents', 'Subagents', runningAgents > 0 ? String(runningAgents) : '')}
      </Box>
      {m.isTerminal ? <Text dimColor>{'─'.repeat(Math.max(0, m.columns))}</Text> : null}
    </Box>
  )
}

function section(E: ElementTable, title: string, count: string, color: Color | undefined, rows: RenderChildren[]) {
  const { Box, Text } = E
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text>
        <Text bold color={color}>
          {title}
        </Text>
        <Text dimColor>{count === '' ? '' : `  ${count}`}</Text>
      </Text>
      {rows}
    </Box>
  )
}

function taskRow(E: ElementTable, act: PaneActions, task: TaskRow, idWidth: number) {
  const { Button, Text } = E
  const isDone = task.status === 'completed'
  const parts = [
    <Text color={STATUS_COLOR[task.status]}>{STATUS_GLYPH[task.status]}</Text>,
    ' ',
    <Text dimColor>{`#${task.id}`.padEnd(idWidth)}</Text>,
    ' ',
    <Text wrap="truncate-end" dimColor={isDone} strikethrough={isDone}>
      {task.subject}
    </Text>,
  ]
  if (task.blockedBy.length > 0 && !isDone) {
    parts.push(<Text color="warning">{` ⧗${task.blockedBy.map(id => `#${id}`).join(',')}`}</Text>)
  }
  return (
    <Button key={`task-${task.id}`} plain onPress={() => act.openTask(task.id)}>
      {parts}
    </Button>
  )
}

// While the model has no task tools: why, and the button that sets the variable.
function taskToolsNotice(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button } = E
  const { state, path, reason } = m.taskTools
  if (state === 'unknown' || state === 'on') return null
  let detail
  if (state === 'off')
    detail = [
      <Text key="why" dimColor>{`On this model Claude Code offers them only with ${TASK_TOOLS_ENV}=1.`}</Text>,
      <Box key="turn-on-row" marginTop={1}>
        <Button key="task-tools-on" label="Turn on" onPress={() => act.turnOnTaskTools()} />
      </Box>,
      <Text key="where" dimColor>{`Adds it to ${path}; your other settings stay as they are.`}</Text>,
    ]
  else if (state === 'checking') detail = [<Text key="checking" dimColor>{`Set in ${path}. Reading the tools again…`}</Text>]
  else if (state === 'restart') detail = [<Text key="restart">{`${TASK_TOOLS_ENV} is set in ${path}. Restart Claude Code to load the task tools.`}</Text>]
  else
    detail = [
      <Text key="manual">{`The board did not change ${path}: ${reason}. Add this to it by hand, then restart Claude Code:`}</Text>,
      <Text key="line">{TASK_TOOLS_LINE}</Text>,
    ]
  return (
    <Box key="task-tools" flexDirection="column" marginBottom={1}>
      <Text color="warning">{"⚠ Claude can't make tasks in this session: the task tools are off."}</Text>
      {detail}
    </Box>
  )
}

function taskList(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button, Input } = E
  const active = m.tasks.filter(t => t.status === 'in_progress')
  const pending = m.tasks.filter(t => t.status === 'pending')
  const done = m.tasks.filter(t => t.status === 'completed')
  // The ids line up: each is padded to the longest shown.
  const idWidth = Math.max(0, ...m.tasks.map(t => t.id.length + 1))
  const rows = (list: readonly TaskRow[]) => list.map(t => taskRow(E, act, t, idWidth))
  // While a goal is open: where the open tasks are filed.
  const summary = summaryLine(m.tasks, m.board.goals)

  return (
    <Box flexDirection="column">
      {taskToolsNotice(E, m, act)}
      <Box marginBottom={1}>
        <Input
          key={`add-task-${m.tasks.length}`}
          label="Add"
          placeholder="a task, Enter adds it"
          submitLabel="add"
          value={m.draft('add-task', '')}
          onInput={text => act.draft('add-task', text)}
          onSubmit={text => act.addTask(text)}
        />
      </Box>
      {summary === '' ? null : (
        <Box marginBottom={1}>
          <Text dimColor>{summary}</Text>
        </Box>
      )}
      {m.tasks.length === 0 ? <Text dimColor>No tasks in this session yet.</Text> : null}
      {active.length > 0 ? section(E, 'In progress', String(active.length), 'claude', rows(active)) : null}
      {pending.length > 0 ? section(E, 'Pending', String(pending.length), undefined, rows(pending)) : null}
      {done.length === 0 ? null : (
        <Button key="toggle-done" label="Done" plain onPress={() => act.toggleDone()}>
          <Text color="success">{`${m.view.showDone ? '▾' : '▸'} Done`}</Text>
          <Text dimColor>{`  ${done.length}`}</Text>
        </Button>
      )}
      {m.view.showDone ? rows(done) : null}
    </Box>
  )
}

function taskEditor(E: ElementTable, m: PaneModel, act: PaneActions, task: TaskRow) {
  const { Box, Text, Button, Input, Select, Markdown } = E
  const blocked = task.blockedBy.length > 0 ? ` · blocked by ${ids(task.blockedBy)}` : ''
  const blocks = task.blocks.length > 0 ? ` · blocks ${ids(task.blocks)}` : ''
  const isOpen = task.status !== 'completed'
  const confirming = m.view.confirmDelete === task.id
  const place = m.place(task.id)

  return (
    <Box flexDirection="column">
      <Button key="back" label="← All tasks" plain dimColor onPress={() => act.back()} />
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        <Text bold>
          <Text color={STATUS_COLOR[task.status]}>{`${STATUS_GLYPH[task.status]} `}</Text>
          {task.subject}
        </Text>
        <Text dimColor>{`#${task.id} · ${STATUS_LABEL[task.status]} ${place.at} of ${place.of}${blocked}${blocks}`}</Text>
      </Box>
      <Input
        key={`subject-${task.id}`}
        label="Title"
        submitLabel="save"
        value={m.draft(`subject-${task.id}`, task.subject)}
        onInput={text => act.draft(`subject-${task.id}`, text)}
        onSubmit={text => act.setSubject(task.id, text)}
      />
      <Select
        key={`status-${task.id}`}
        label="Status"
        options={STATUS_OPTIONS}
        value={task.status}
        onSelect={value => act.setStatus(task.id, value as TaskStatus)}
      />
      <Input
        key={`desc-${task.id}`}
        label="Description"
        rows={6}
        submitLabel="save"
        value={m.draft(`desc-${task.id}`, task.description)}
        onInput={text => act.draft(`desc-${task.id}`, text)}
        onSubmit={text => act.setDescription(task.id, text)}
      />
      <Box flexDirection="row" flexWrap="wrap" columnGap={3} marginTop={1}>
        {isOpen ? <Button key="move-top" label="⇈ Top" plain onPress={() => act.moveTask(task.id, 'top')} /> : null}
        {isOpen ? <Button key="move-up" label="↑ Up" plain onPress={() => act.moveTask(task.id, 'up')} /> : null}
        {isOpen ? <Button key="move-down" label="↓ Down" plain onPress={() => act.moveTask(task.id, 'down')} /> : null}
        <Button key="delete" label="Delete" plain onPress={() => act.askDelete(task.id)}>
          <Text color="error">✕ Delete</Text>
        </Button>
      </Box>
      {confirming ? (
        <Box flexDirection="row" flexWrap="wrap" columnGap={2} marginTop={1}>
          <Text color="error">{`Delete #${task.id}?`}</Text>
          <Button key="delete-yes" label="Delete it" variant="primary" onPress={() => act.deleteTask(task.id)} />
          <Button key="delete-no" label="Keep it" onPress={() => act.cancelDelete()} />
        </Box>
      ) : null}
      {task.description.trim() !== '' ? (
        <Box flexDirection="column" marginTop={1} borderStyle="round" borderDimColor paddingX={1}>
          <Markdown text={task.description} />
        </Box>
      ) : null}
    </Box>
  )
}

// A goal's row: its id (a task names it as `[g2]`), then whether it is the
// primary or the secondary goal, how many of its tasks are open, and who added it.
function goalRow(E: ElementTable, m: PaneModel, act: PaneActions, goal: Goal) {
  const { Button, Text } = E
  const role = goalRole(m.board.goals, goal.id)
  const open = countsByTag(m.tasks, m.board.goals).get(goal.id)?.open ?? 0
  const notes = [role, open > 0 ? `${open} open` : '', goal.by === 'claude' ? 'by Claude' : ''].filter(note => note !== '').join(', ')
  return (
    <Button key={`goal-${goal.id}`} plain onPress={() => act.openGoal(goal.id)}>
      <Text color={goal.isDone ? 'success' : undefined}>{goal.isDone ? '✓' : '□'}</Text>
      {' '}
      <Text color={role === 'primary' ? 'claude' : undefined} dimColor={role === ''}>
        {notes === '' ? goal.id : `${goal.id} (${notes})`}
      </Text>
      {' '}
      <Text wrap="truncate-end" dimColor={goal.isDone} strikethrough={goal.isDone}>
        {goal.text}
      </Text>
    </Button>
  )
}

function projectView(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Input } = E
  const done = m.board.goals.filter(g => g.isDone).length

  return (
    <Box flexDirection="column">
      <Input
        key="name"
        label="Name"
        placeholder="Session name"
        submitLabel="save"
        value={m.draft('name', m.board.name)}
        onInput={text => act.draft('name', text)}
        onSubmit={text => act.setName(text)}
      />
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        <Input
          key="background"
          label="Background"
          rows={5}
          placeholder="What this session is for, what Claude should know"
          submitLabel="save"
          value={m.draft('background', m.board.background)}
          onInput={text => act.draft('background', text)}
          onSubmit={text => act.setBackground(text)}
        />
      </Box>
      {section(E, 'Goals', m.board.goals.length > 0 ? `${done} of ${m.board.goals.length} done` : '', 'claude', [
        ...m.board.goals.map(g => goalRow(E, m, act, g)),
        <Input
          key={`add-goal-${m.board.goals.length}`}
          label="Add"
          placeholder="a goal, Enter adds it"
          submitLabel="add"
          value={m.draft('add-goal', '')}
          onInput={text => act.draft('add-goal', text)}
          onSubmit={text => act.addGoal(text)}
        />,
      ])}
      {planSection(E, m, act)}
    </Box>
  )
}

function goalEditor(E: ElementTable, m: PaneModel, act: PaneActions, goal: Goal) {
  const { Box, Button, Input, Text } = E
  // The tasks whose subject opens with this goal's tag, in board order.
  const filed = tasksOf(m.tasks, m.board.goals, goal.id)
  const open = filed.filter(t => t.status !== 'completed').length

  return (
    <Box flexDirection="column">
      <Button key="goal-back" label="← Project" plain dimColor onPress={() => act.tab('project')} />
      <Box flexDirection="column" marginTop={1}>
        <Input
          key={`goal-text-${goal.id}`}
          label="Goal"
          submitLabel="save"
          value={m.draft(`goal-text-${goal.id}`, goal.text)}
          onInput={text => act.draft(`goal-text-${goal.id}`, text)}
          onSubmit={text => act.setGoalText(goal.id, text)}
        />
      </Box>
      <Box flexDirection="row" flexWrap="wrap" columnGap={3} marginTop={1}>
        <Button
          key="goal-done"
          label={goal.isDone ? 'Mark open' : 'Mark done'}
          plain
          onPress={() => act.toggleGoal(goal.id)}
        >
          <Text color={goal.isDone ? undefined : 'success'}>{goal.isDone ? '□ Mark open' : '✓ Mark done'}</Text>
        </Button>
        <Button key="goal-up" label="↑ Up" plain onPress={() => act.moveGoal(goal.id, 'up')} />
        <Button key="goal-down" label="↓ Down" plain onPress={() => act.moveGoal(goal.id, 'down')} />
        <Button key="goal-delete" label="Delete" plain onPress={() => act.deleteGoal(goal.id)}>
          <Text color="error">✕ Delete</Text>
        </Button>
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {goal.by === 'claude' ? <Text dimColor>Added by Claude.</Text> : null}
        {filed.length === 0 ? (
          <Text dimColor>{`No task carries [${goal.id}] yet.`}</Text>
        ) : (
          section(
            E,
            'Tasks of this goal',
            `${open} open of ${filed.length}`,
            undefined,
            filed.map(t => (
              <Text key={`goal-task-${t.id}`} wrap="truncate-end" dimColor={t.status === 'completed'}>
                {`${STATUS_GLYPH[t.status]} #${t.id} ${t.subject}`}
              </Text>
            )),
          )
        )}
      </Box>
    </Box>
  )
}
