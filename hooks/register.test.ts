import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionMessage } from 'claude-code'

import { GOAL_RULES_VERSION } from './board'
import { BOARD_VERSION, COORDINATOR_HEADER, COORDINATOR_OFF, COORDINATOR_WAKE, goalsRevision } from './requests'
import { TASK_TOOLS_LINE, TASK_TOOLS_OFF } from './tasktools'

const CONFIG = '/cfg'
const SID = 's1'
const BOARD_FILE = `${CONFIG}/plugins/data/project-board/${SID}.json`
const TASKS = `${CONFIG}/tasks/${SID}`

const PANE = {
  plugin: 'project-board',
  component: 'Pane',
  requestId: 'project-board',
  props: {
    title: 'Board',
    isFocused: true,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

type Task = { id: string; subject: string; status: string; description?: string; blockedBy?: string[] }

const TASK_LIST: Task[] = [
  { id: '1', subject: 'Write tests', status: 'pending' },
  { id: '2', subject: 'Build the pane', status: 'in_progress' },
  { id: '3', subject: 'Spike', status: 'completed' },
  { id: '4', subject: 'Ship it', status: 'pending', blockedBy: ['1'] },
]

const board = (fields: Record<string, unknown>) => ({
  version: 1,
  sessionId: SID,
  name: '',
  background: '',
  goals: [],
  order: [],
  definitionRow: null,
  updatedAt: '',
  ...fields,
})

// Everything beneath the mod: files on a map, the task tools writing them as
// the engine does, the conversation's rows, a compaction that drops rows.
function engine(on: On, tasks: Task[], boardText?: string, opts: { refuseRegisters?: number; noRemove?: boolean; noTaskTools?: boolean; toolListFails?: boolean; dropWritesTo?: string } = {}) {
  const files = new Map<string, string>()
  const mtimes = new Map<string, number>()
  let mtime = 1
  const write = (path: string, text: string) => {
    files.set(path, text)
    mtime += 1
    mtimes.set(path, mtime)
  }
  for (const t of tasks) {
    write(`${TASKS}/${t.id}.json`, JSON.stringify({ description: '', activeForm: '', blocks: [], blockedBy: [], ...t }))
  }
  if (boardText !== undefined) write(BOARD_FILE, boardText)
  const taskCalls: Record<string, unknown>[] = []
  // The conversation's rows as `$.session.messages` reads them.
  const convo: SessionMessage[] = []
  // Each subagent's own conversation, and what the engine lists now.
  const agentConvos = new Map<string, SessionMessage[]>()
  const agentList: Record<string, unknown>[] = []
  const sends: { to: string; text: string }[] = []
  const submits: string[] = []
  // `gh pr view <target> --json …` answers from here, by target.
  const ghViews = new Map<string, Record<string, unknown>>()
  const ghCalls: string[][] = []
  const renames: string[] = []
  const dropped = new Set<string>()
  // The toasts the board showed the person.
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
  const session = mock.session(on)
  const clock = mock.clock(on)

  mock.env(on, { HOME: '/home', CLAUDE_CONFIG_DIR: CONFIG })
  on('session.id', () => ({ value: SID }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.state', (_, e) => ({ status: e.status }))
  let refusals = opts.refuseRegisters ?? 0
  let registers = 0
  on('command.register', () => {
    if (refusals > 0) {
      refusals -= 1
      throw new Error('$.command.register is not available in this mode: no session is bound in this process')
    }
    registers += 1
    return { value: { command: 'board' } }
  })
  // The pane as a surface holds it: `isPlaced` false stands for a reload having
  // closed it, or a narrow terminal it waits undrawn in.
  const pane = { isPlaced: true, opens: 0 }
  on('ui.open', () => {
    pane.opens += 1
    pane.isPlaced = true
    return { value: { isPlaced: true } }
  })
  on('ui.panes', () => ({
    value: pane.isPlaced ? [{ id: 'project-board', title: 'Board', isShown: true, isFocused: false, isPlaced: true }] : [],
  }))
  on('ui.close', () => ({ value: undefined }))
  on('command.run', (_, e) => {
    renames.push(String(e.args))
    return { text: `Session renamed to: ${e.args}` }
  })
  on('fs.exists', (_, e) => ({ value: files.has(e.path) || [...files.keys()].some(k => k.startsWith(`${e.path}/`)) }))
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: text }
  })
  on('fs.stat', (_, e) => {
    if (!files.has(e.path)) throw new Error(`ENOENT: ${e.path}`)
    return { value: { kind: 'file' as const, size: files.get(e.path)?.length ?? 0, mtimeMs: mtimes.get(e.path) ?? 0, isLink: false } }
  })
  // Every write the mod made, in order: path, text.
  const writes: [string, string][] = []
  on('fs.write', (_, e) => {
    writes.push([e.path, e.text])
    // `dropWritesTo`: a write that reports done and does not land.
    if (e.path !== opts.dropWritesTo) write(e.path, e.text)
    return { value: undefined }
  })
  // Claude Code 2.1.332 has no `$.fs.remove`: `noRemove` stands for it.
  on('fs.remove', (_, e) => {
    if (opts.noRemove) throw new TypeError('$.fs.remove is not a function')
    files.delete(e.path)
    return { value: undefined }
  })
  on('fs.list', (_, e) => ({
    value: [...files.keys()]
      .filter(k => k.startsWith(`${e.path}/`) && !k.slice(e.path.length + 1).includes('/'))
      .map(k => ({ name: k.slice(e.path.length + 1), kind: 'file' as const, isLink: false, size: files.get(k)?.length ?? 0, mtimeMs: mtime })),
  }))
  on('agent.list', () => ({ value: agentList as never }))
  on('session.cwd', () => ({ value: '/repo/sub' }))
  // The plugin's store, as the engine keeps it: a version per key, and a
  // conditional write that lands only at the version it names. `beforeSet`
  // stands for another session writing between a read and a write.
  const store = new Map<string, unknown>()
  const versions = new Map<string, number>()
  const storeHooks: { beforeSet?: () => void; failGet?: boolean } = {}
  const putStore = (key: string, value: unknown) => {
    store.set(key, JSON.parse(JSON.stringify(value)))
    versions.set(key, (versions.get(key) ?? 0) + 1)
  }
  on('store.get', (_, e) => {
    if (storeHooks.failGet) throw new Error('the store is locked')
    return e.isVersioned ? { value: store.get(e.key), version: versions.get(e.key) ?? 0 } : { value: store.get(e.key) }
  })
  on('store.set', (_, e) => {
    const hook = storeHooks.beforeSet
    storeHooks.beforeSet = undefined
    hook?.()
    const version = versions.get(e.key) ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    putStore(e.key, e.value)
    return { value: e.ifVersion !== undefined ? { isSet: true, version: version + 1 } : undefined }
  })
  on('session.messages', (_, e) => {
    if (e.agentId !== undefined) {
      const rows = agentConvos.get(e.agentId)
      if (rows === undefined) return { value: { deny: `no agent ${e.agentId}` } }
      if (e.last !== undefined) return { value: rows.slice(-e.last) }
      const at = rows.findIndex(row => row.uuid === e.after)
      return { value: at === -1 ? { deny: `no row ${e.after}` } : rows.slice(at + 1) }
    }
    if (e.last !== undefined) return { value: convo.slice(-e.last) }
    const at = convo.findIndex(row => row.uuid === e.after)
    if (at !== -1 && !dropped.has(String(e.after))) return { value: convo.slice(at + 1) }
    const isLive = session.appended().some(row => row.uuid === e.after) && !dropped.has(String(e.after))
    return { value: isLive ? [] : { deny: `no row ${e.after}` } }
  })
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git') return { value: { exitCode: 0, stdout: '/repo/.git\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    ghCalls.push([...e.argv])
    const view = ghViews.get(String(e.argv[3]))
    const ran = view ? { exitCode: 0, stdout: JSON.stringify(view), stderr: '' } : { exitCode: 1, stdout: '', stderr: 'no pull requests found\n' }
    return { value: { ...ran, isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.send', (_, e) => {
    sends.push({ to: e.to, text: e.text })
    return { isDelivered: true as const }
  })
  on('prompt.submit', (_, e) => {
    submits.push(e.text)
    return { text: e.text }
  })
  // The model's tools. TaskStop is there either way, as in the engine; the
  // task tools only until `noTaskTools`, and `setTaskTools` changes it.
  let hasTaskTools = opts.noTaskTools !== true
  const setTaskTools = (has: boolean) => {
    hasTaskTools = has
  }
  on('tool.list', () => {
    if (opts.toolListFails) throw new Error('tool list unavailable')
    const names = [...(hasTaskTools ? ['TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate'] : []), 'TaskStop', 'Bash']
    return { value: names.map(name => ({ name, description: '', mcp: false })) }
  })
  on('tool.call', (_, e) => {
    // The engine stamps each call with an id; the record keeps what the mod asked.
    const { tool_use_id: _id, ...input } = e as unknown as Record<string, unknown>
    if (input.tool === 'ListAgents') {
      return { result: { listing: '', sections: [{ kind: 'sessions', total: 1, rows: [{ name: 'docs-session', ref: 'r1', status: 'idle' }] }] } }
    }
    taskCalls.push(input)
    if (input.tool === 'TaskCreate') {
      const ids = [...files.keys()].filter(k => k.startsWith(`${TASKS}/`)).map(k => Number(k.slice(TASKS.length + 1, -5)))
      const id = String(Math.max(0, ...ids) + 1)
      write(`${TASKS}/${id}.json`, JSON.stringify({ id, subject: input.subject, description: input.description, activeForm: '', status: 'pending', blocks: [], blockedBy: [] }))
      return { result: { task: { id, subject: input.subject } } }
    }
    if (input.tool === 'TaskUpdate') {
      const path = `${TASKS}/${input.taskId}.json`
      const held = JSON.parse(files.get(path) ?? '{}') as Record<string, unknown>
      if (input.status === 'deleted') files.delete(path)
      else {
        const { tool: _tool, taskId: _id, ...fields } = input
        write(path, JSON.stringify({ ...held, ...fields }))
      }
      mtime += 1
      return { result: { success: true, taskId: input.taskId } }
    }
    return { result: {} }
  })

  // The rows the board appended, less the one-time note about its tools (its
  // own test reads it through allRows).
  const allRows = () => session.appended().map(row => row.message.content.map(b => String((b as { text?: string }).text)).join(''))
  const rows = () => allRows().filter(text => !text.startsWith("This session's project board gives you two tools"))
  // The rows that carried the board's definition.
  const definitionRows = () => session.appended().filter(row => row.message.content.some(b => String((b as { text?: string }).text).startsWith('Project board of this session')))
  const storedBoard = () => JSON.parse(files.get(BOARD_FILE) ?? 'null') as Record<string, unknown> | null
  return { pane, toasts, store, putStore, storeHooks, allRows, definitionRows, agentConvos, agentList, files, write, writes, setTaskTools, taskCalls, renames, dropped, session, clock, rows, storedBoard, registers: () => registers, convo, sends, submits, ghViews, ghCalls }
}

const taskKeys = async (ui: { findAll: (q: { type: string }) => Promise<{ key: string | undefined }[]> }) =>
  (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '').filter(k => k.startsWith('task-'))

test('the pane lists every task in board order, done ones folded, on every surface', async ($, on) => {
  const goals = [{ id: 'g1', text: 'Ship stage 1', isDone: false }]
  const tasks = TASK_LIST.map(t => (t.id === '2' ? { ...t, description: 'Build it **now**' } : t))
  const messages = [{ id: 'm1', dir: 'in', peer: 'docs-session', address: '', text: 'Hello', at: '2026-12-01T01:00:00.000Z', isHandled: false }]
  const prs = [{ url: 'https://github.com/o/r/pull/7', repo: 'o/r', number: 7, title: 'Seven', state: 'OPEN', isDraft: false, reviewDecision: '', checks: { pass: 1, fail: 0, pending: 0 }, verdict: '', checkedAt: '', error: '' }]
  const findings = [{ id: 'f1', title: 'Leak', detail: 'grows', location: 'a.ts:3', severity: 'high', status: 'open', taskId: null, by: 'claude', at: '2026-12-01T01:00:00.000Z' }]
  const decisions = [{ id: 'd1', sourceId: '', question: 'Ship now?', options: [{ label: 'Yes', effect: 'today' }, { label: 'No', effect: '' }], recommendation: 'Yes', status: 'open', answer: '', words: '', by: 'claude', isConfirmed: false, at: '2026-12-01T01:00:00.000Z', decidedAt: '' }]
  const agents = [{ id: 'r1', parentId: '', description: 'Review the pull', type: 'Explore', model: 'sonnet', effort: '', isolation: '', isBackground: true, name: '', status: 'running', startedAt: '', tokens: 2000, cwd: '/', seenAt: '2026-12-01T01:00:00.000Z', isRead: false }]
  const box = engine(on, tasks, JSON.stringify(board({ name: 'Board mod', order: ['4', '1'], goals, messages, prs, findings, decisions, agents, plan: { path: '/cfg/plans/p.md', by: 'person' } })))
  box.agentList.push({ id: 'r1', description: 'Review the pull', type: 'Explore', status: 'running', tokenCount: 2000 })
  box.putStore('decisions:/repo/.git', { format: 1, repo: 'repo', decisions: [{ id: 'p1', question: 'Shared?', options: [], recommendation: '', answer: 'Yes', words: '', by: 'person', status: 'decided', isPinned: true, fromSession: 'x', sourceId: '', at: '2026-12-01T01:00:00.000Z', decidedAt: '2026-12-01T01:00:00.000Z' }] })
  box.write('/cfg/plans/p.md', '# Plan\n\n- [ ] step one\n')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // In progress first, then pending in the person's order; done folded.
    expect(await taskKeys(ui)).toEqual(['task-2', 'task-4', 'task-1'])
    expect((await ui.find({ key: 'task-4' }))?.text).toContain('⧗#1')
    await ui.press({ key: 'toggle-done' })
    expect(await taskKeys(ui)).toEqual(['task-2', 'task-4', 'task-1', 'task-3'])
    await ui.press({ key: 'toggle-done' })
    // Every view draws on every surface: the editor (with its preview card),
    // the project tab and the goal editor.
    await ui.press({ key: 'task-2' })
    expect(await ui.drawn()).toMatchObject({ type: 'Box' })
    expect(await ui.find({ key: 'move-top' })).toBeDefined()
    await ui.press({ key: 'back' })
    await ui.press({ key: 'tab-project' })
    expect(await ui.drawn()).toMatchObject({ type: 'Box' })
    expect((await ui.find({ type: 'Text', text: /linked by you/ }))?.text).toContain('Plan')
    await ui.press({ key: 'plan-edit' })
    expect(await ui.find({ key: 'plan-text' })).toBeDefined()
    await ui.press({ key: 'plan-back' })
    await ui.press({ key: 'goal-g1' })
    expect(await ui.drawn()).toMatchObject({ type: 'Box' })
    expect(await ui.find({ key: 'goal-done' })).toBeDefined()
    // The Messages tab, a message and a new message to a listed session.
    await ui.press({ key: 'tab-messages' })
    expect(await ui.drawn()).toMatchObject({ type: 'Box' })
    await ui.press({ key: 'msg-m1' })
    expect(await ui.find({ key: 'reply-m1' })).toBeDefined()
    await ui.press({ key: 'message-back' })
    await ui.press({ key: 'peer-docs-session' })
    expect(await ui.find({ key: 'compose-docs-session' })).toBeDefined()
    await ui.press({ key: 'compose-back' })
    // The PRs tab and a PR; the Bugs tab and a finding.
    await ui.press({ key: 'tab-prs' })
    expect(await ui.drawn()).toMatchObject({ type: 'Box' })
    await ui.press({ key: 'pr-o/r-7' })
    expect(await ui.find({ key: 'pr-remove' })).toBeDefined()
    await ui.press({ key: 'pr-back' })
    await ui.press({ key: 'tab-bugs' })
    expect(await ui.drawn()).toMatchObject({ type: 'Box' })
    await ui.press({ key: 'finding-f1' })
    expect(await ui.find({ key: 'finding-task' })).toBeDefined()
    await ui.press({ key: 'finding-back' })
    // The Decisions tab and a question waiting for the person.
    await ui.press({ key: 'tab-decisions' })
    expect(await ui.drawn()).toMatchObject({ type: 'Box' })
    await ui.press({ key: 'decision-d1' })
    expect(await ui.find({ key: 'decision-pick-0' })).toBeDefined()
    await ui.press({ key: 'decision-back' })
    await ui.press({ key: 'project-p1' })
    expect(await ui.find({ key: 'project-pin' })).toBeDefined()
    await ui.press({ key: 'project-back' })
    // The Subagents tab and a running agent.
    await ui.press({ key: 'tab-agents' })
    expect(await ui.drawn()).toMatchObject({ type: 'Box' })
    await ui.press({ key: 'agent-r1' })
    expect(await ui.find({ key: 'agent-message-r1' })).toBeDefined()
    await ui.press({ key: 'agent-back' })
    await ui.press({ key: 'tab-tasks' })
    await ui.unmount()
  }
})

test('renaming a task calls TaskUpdate and tells Claude once, 3 s after the change', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'task-1' })
  await ui.input({ key: 'subject-1', text: 'Write the tests' })

  expect(box.taskCalls).toContainEqual({ tool: 'TaskUpdate', taskId: '1', subject: 'Write the tests' })
  expect(box.rows()).toEqual([])
  await box.clock.advance(2999)
  expect(box.rows()).toEqual([])
  await box.clock.advance(1)
  // The board itself is empty: only the change goes, no definition.
  expect(box.rows()).toHaveLength(1)
  expect(box.rows()[0]).toContain('task #1 renamed to "Write the tests"')
  await ui.unmount()
})

test('adding and deleting a task go through the task tools', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  await ui.input({ key: 'add-task-4', text: 'Write the README' })
  expect(box.taskCalls).toContainEqual({ tool: 'TaskCreate', subject: 'Write the README', description: '' })
  expect(await taskKeys(ui)).toContain('task-5')

  await ui.press({ key: 'task-5' })
  await ui.press({ key: 'delete' })
  expect(box.taskCalls.filter(c => c.status === 'deleted')).toEqual([])
  await ui.press({ key: 'delete-yes' })
  expect(box.taskCalls).toContainEqual({ tool: 'TaskUpdate', taskId: '5', status: 'deleted' })
  expect(await taskKeys(ui)).not.toContain('task-5')

  await box.clock.advance(3000)
  expect(box.rows()).toHaveLength(1)
  expect(box.rows()[0]).toContain('added task #5: "Write the README"')
  expect(box.rows()[0]).toContain('deleted task #5')
  await ui.unmount()
})

test('moving a task writes the order and sends the definition, which states it', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'task-1' })
  expect((await ui.find({ type: 'Text', text: /^#1 ·/ }))?.text).toContain('Pending 1 of 2')
  await ui.press({ key: 'move-down' })
  expect((await ui.find({ type: 'Text', text: /^#1 ·/ }))?.text).toContain('Pending 2 of 2')

  // The move shows where the pane draws it: within the pending group.
  expect(box.storedBoard()?.order).toEqual(['2', '4', '1', '3'])
  await ui.press({ key: 'back' })
  expect(await taskKeys(ui)).toEqual(['task-2', 'task-4', 'task-1'])
  await box.clock.advance(3000)
  // No definition was live: it goes, and the order change it states is not repeated.
  expect(box.rows()).toHaveLength(1)
  expect(box.rows()[0]).toContain('Task order the person set (top first, work in this order): #2, #4, #1')
  expect(box.storedBoard()?.definitionRow).toBe(box.session.appended()[0]?.uuid)
  await ui.unmount()
})

test('a turn sends the definition when no row carries it, and never twice', async ($, on) => {
  const goals = [{ id: 'g1', text: 'Ship stage 1', isDone: false }]
  const box = engine(on, TASK_LIST, JSON.stringify(board({ name: 'Board mod', goals })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })

  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.rows()).toHaveLength(1)
  expect(box.rows()[0]).toContain('Name: Board mod')
  expect(box.rows()[0]).toContain('- [ ] g1: Ship stage 1')

  // The row still anchors: nothing more.
  await $.turn.start({ text: 'again', turnId: 't2' })
  expect(box.rows()).toHaveLength(1)

  // A compaction dropped it: the next turn sends it again and records the new row.
  box.dropped.add(String(box.definitionRows()[0]?.uuid))
  await $.turn.start({ text: 'after compact', turnId: 't3' })
  expect(box.rows()).toHaveLength(2)
  expect(box.storedBoard()?.definitionRow).toBe(box.definitionRows()[1]?.uuid)

  // A subagent's turn sends nothing.
  box.dropped.add(String(box.definitionRows()[1]?.uuid))
  await $.turn.start({ text: 'sub', turnId: 't4', agentId: 'a1' })
  expect(box.rows()).toHaveLength(2)
})

test('a session told the goal rules of an earlier version is sent the definition again at its next turn, once', async ($, on) => {
  const goals = [
    { id: 'g1', text: 'Ship stage 1', isDone: false },
    { id: 'g2', text: 'Ship stage 2', isDone: false },
  ]
  // 0.6.0 sent the definition in row r0, which is still in the conversation, and recorded no rules version.
  const box = engine(on, TASK_LIST, JSON.stringify(board({ version: 2, name: 'Board mod', goals, definitionRow: 'r0', isToolsNoteSent: true })))
  box.convo.push(peerRow('r0', 'docs', 'The old definition'))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.definitionRows()).toHaveLength(1)
  expect(String((box.definitionRows()[0]?.message.content[0] as { text?: string }).text)).toContain('Secondary goal (the next goal not done')
  expect(box.storedBoard()?.rulesTold).toBe(GOAL_RULES_VERSION)
  expect(box.storedBoard()?.definitionRow).toBe(box.definitionRows()[0]?.uuid)
  await $.turn.start({ text: 'again', turnId: 't2' })
  expect(box.definitionRows()).toHaveLength(1)
})

test('a session told these goal rules, its definition still in the conversation, is sent nothing', async ($, on) => {
  const goals = [{ id: 'g1', text: 'Ship stage 1', isDone: false }]
  const box = engine(on, TASK_LIST, JSON.stringify(board({ version: 2, name: 'Board mod', goals, definitionRow: 'r0', isToolsNoteSent: true, rulesTold: GOAL_RULES_VERSION })))
  box.convo.push(peerRow('r0', 'docs', 'The definition'))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.definitionRows()).toHaveLength(0)
})

test('the project tab saves the name, renames the session and keeps goals', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'tab-project' })
  await ui.input({ key: 'name', text: 'project-board' })
  await ui.input({ key: 'add-goal-0', text: 'Tasks pane' })
  await ui.input({ key: 'add-goal-1', text: 'Messages tab' })
  await ui.press({ key: 'goal-g1' })
  await ui.press({ key: 'goal-done' })

  expect(box.renames).toEqual(['project-board'])
  expect(box.storedBoard()?.name).toBe('project-board')
  expect(box.storedBoard()?.goals).toEqual([
    { id: 'g1', text: 'Tasks pane', isDone: true },
    { id: 'g2', text: 'Messages tab', isDone: false },
  ])
  await box.clock.advance(3000)
  // The definition carries the name and goals; their change lines are not repeated.
  expect(box.rows()).toHaveLength(1)
  expect(box.rows()[0]).toContain('- [x] g1: Tasks pane')
  await ui.unmount()
})

test('a board file this version does not read is left as it is', async ($, on) => {
  const text = JSON.stringify({ version: 3, sessionId: SID, name: 'future' })
  const box = engine(on, TASK_LIST, text)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: /not a board this version reads/ }))?.text).toContain(BOARD_FILE)
  await ui.press({ key: 'tab-project' })
  await ui.input({ key: 'name', text: 'overwrite?' })
  expect(box.files.get(BOARD_FILE)).toBe(text)
  // A task call that goes through clears the notice, never the warning.
  await ui.press({ key: 'tab-tasks' })
  await ui.input({ key: 'add-task-4', text: 'one more' })
  expect((await ui.find({ type: 'Text', text: /not a board this version reads/ }))?.text).toContain(BOARD_FILE)
  await ui.unmount()
})

test('a value an earlier version stored is declined', async ($, on) => {
  engine(on, [])
  on('state.get', () => ({ value: { value: [{ id: 1 }], version: 1 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: /No tasks/ }))?.text).toBe('No tasks in this session yet.')
  await ui.unmount()
})

test('in a process that holds no session yet, the start waits and the next turn starts the board', async ($, on) => {
  const box = engine(on, TASK_LIST, JSON.stringify(board({ name: 'Board mod' })), { refuseRegisters: 1 })
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect(box.registers()).toBe(0)

  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.registers()).toBe(1)
  expect(box.rows()).toHaveLength(1)
  expect(box.rows()[0]).toContain('Name: Board mod')

  // Registered and started once: a later turn does neither again.
  await $.turn.start({ text: 'again', turnId: 't2' })
  expect(box.registers()).toBe(1)
})

const peerRow = (uuid: string, name: string, body: string) => ({
  role: 'user' as const,
  uuid,
  toolUses: [],
  text: `Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/cc-socks/9.sock" from-name="${name}" from-mode="prompting">\n${body}\n</cross-session-message>`,
})
const sendRow = (uuid: string, id: string, to: string, message: string, result: string) => ({
  role: 'assistant' as const,
  uuid,
  text: '',
  toolUses: [{ tool_use_id: id, tool: 'SendMessage', input: { to, message }, text: result }],
})
const INBOX = 'in that session\'s inbox, not yet read by its Claude'

test('the turn reads messages between sessions; waiting on clears when the other session answers', async ($, on) => {
  const box = engine(on, TASK_LIST)
  // History from before the board ran is logged as handled: no old send waits.
  box.convo.push(peerRow('r0', 'docs', 'An old note'))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't0' })
  expect(box.storedBoard()?.messages).toMatchObject([{ id: 'r0', isHandled: true }])

  box.convo.push(sendRow('r1', 'call-1', 'docs-session', 'Can you check the pull?', `"Can you check" → docs-session (another Claude session); ${INBOX}`))
  box.convo.push(sendRow('r2', 'call-2', 'a77579bde566e6d67', 'agent work', 'Message queued for delivery to a77579bde566e6d67 at its next tool round'))
  await $.turn.start({ text: 'hi', turnId: 't1' })

  // The send to another session is logged; the send to this session's own agent is not.
  expect(box.storedBoard()?.messages).toMatchObject([{ id: 'r0' }, { id: 'call-1', dir: 'out', peer: 'docs-session', isHandled: false }])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-messages' })
  expect(await ui.find({ key: 'waiting-call-1' })).toBeDefined()
  expect((await ui.find({ key: 'peer-docs-session' }))?.text).toContain('docs-session')

  // The answer comes as a row; the next read logs it and the wait ends.
  box.convo.push(peerRow('r3', 'docs-session', 'Checked: the pull is fine.'))
  await $.turn.start({ text: 'next', turnId: 't2' })
  expect(await ui.find({ key: 'waiting-call-1' })).toBeUndefined()
  expect((await ui.find({ key: 'msg-r3' }))?.text).toContain('Checked: the pull is fine.')
  // Nothing the person set and no compaction: no board note for the tracked part.
  expect(box.rows()).toEqual([])
  await ui.unmount()
})

test('a reply goes to the address the message came from and Claude is told; ask Claude submits no peer words', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.convo.push(peerRow('r0', 'docs', 'An old note'))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't0' })
  box.convo.push(peerRow('r1', 'docs-session', 'PEER-ONLY-WORDS please review #12'))
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-messages' })
  await ui.press({ key: 'msg-r1' })

  await ui.input({ key: 'reply-r1', text: 'On it after lunch.' })
  expect(box.sends).toEqual([{ to: 'uds:/tmp/cc-socks/9.sock', text: 'On it after lunch.' }])
  expect(box.storedBoard()?.messages).toMatchObject([{ id: 'r0' }, { id: 'r1', dir: 'in' }, { dir: 'out', peer: 'docs-session', text: 'On it after lunch.' }])
  await box.clock.advance(3000)
  expect(box.rows()[0]).toContain('the person sent docs-session a message from the pane:\nOn it after lunch.')

  await ui.press({ key: 'ask-claude' })
  expect(box.submits).toHaveLength(1)
  expect(box.submits[0]).toContain('docs-session')
  expect(box.submits[0]).not.toContain('PEER-ONLY-WORDS')
  expect((box.storedBoard()?.messages as { isHandled: boolean }[])[1]?.isHandled).toBe(true)
  await ui.unmount()
})

test('a board holding only what it tracks sends the definition once the rows read before are gone', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.convo.push(peerRow('r0', 'docs', 'An old note'))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.turn.start({ text: 'hi', turnId: 't0' })
  box.convo.push(sendRow('r1', 'call-1', 'docs-session', 'Can you check the pull?', `→ docs-session; ${INBOX}`))
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.rows()).toEqual([])

  // A compaction took the rows the board had read.
  box.dropped.add('r1')
  await $.turn.start({ text: 'after compact', turnId: 't2' })
  expect(box.rows()).toHaveLength(1)
  expect(box.rows()[0]).toContain("Tracked by the board from this conversation (not the person's words):")
  expect(box.rows()[0]).toContain('waiting on a reply from docs-session')
  expect(box.rows()[0]).not.toContain('standing definition')
})

test('a description the person saves reaches Claude with its text', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'task-1' })
  await ui.input({ key: 'desc-1', text: 'Cover the reorder path.\nAnd the delete path.' })
  await box.clock.advance(3000)
  expect(box.rows()[0]).toContain('task #1 description now:\nCover the reorder path.\nAnd the delete path.')
  await ui.unmount()
})

const PR_URL = 'https://github.com/o/r/pull/12'
const prView = (state: string, verdict: string) => ({
  url: PR_URL,
  number: 12,
  title: 'Add the board',
  state,
  isDraft: false,
  reviewDecision: 'REVIEW_REQUIRED',
  statusCheckRollup: [{ conclusion: 'SUCCESS' }, { conclusion: 'FAILURE' }],
  reviews: [{ body: `## Codex review\n\n### ${verdict}`, submittedAt: '2026-12-01T00:00:00Z' }],
})

test('a gh pr create in the rows puts its PR on the board; the PRs tab reads it, every 3 min while shown', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.ghViews.set(PR_URL, prView('OPEN', '🔴 Changes needed'))
  box.convo.push({ role: 'assistant', uuid: 'r1', text: '', toolUses: [{ tool_use_id: 'b1', tool: 'Bash', input: { command: 'gh pr create --fill' }, text: `${PR_URL}\n` }] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await box.clock.settle()

  expect(box.ghCalls[0]).toEqual(['gh', 'pr', 'view', PR_URL, '--json', 'number,title,state,isDraft,reviewDecision,statusCheckRollup,reviews,url'])
  expect((box.storedBoard()?.prs as Record<string, unknown>[])[0]).toMatchObject({ number: 12, state: 'OPEN', checks: { pass: 1, fail: 1, pending: 0 }, verdict: '🔴 Changes needed' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-prs' })
  const reads = box.ghCalls.length
  box.ghViews.set(PR_URL, prView('MERGED', '🟢 Approval recommended'))
  await box.clock.advance(180_000)
  expect(box.ghCalls.length).toBe(reads + 1)
  // Merged: off the open list, and no longer read.
  expect(await ui.find({ key: 'pr-o/r-12' })).toBeUndefined()
  await box.clock.advance(180_000)
  expect(box.ghCalls.length).toBe(reads + 1)
  // Nothing the person did: no change note. The read saw it go from open to
  // merged, but no task names #12: no merge note either, not even the task in
  // progress (a read may find an old merge).
  expect(box.rows()).toEqual([])
  await ui.unmount()
})

const MERGE_FIELDS = 'number,title,state,mergedAt,url'
const trackedPr = { url: PR_URL, repo: 'o/r', number: 12, title: 'Add the board', state: 'OPEN', isDraft: false, reviewDecision: '', checks: { pass: 0, fail: 0, pending: 0 }, verdict: '', checkedAt: '', error: '', agentId: '' }
const mergedView = (at: number) => ({ ...prView('MERGED', ''), mergedAt: new Date(at).toISOString().replace(/\.\d+Z$/, 'Z') })
const contextOf = (ran: unknown) => ((ran as { context?: readonly string[] }).context ?? []).join('\n')

test('a main-loop gh pr merge brings the open tasks that name the PR with its result; the tracked PR turns merged', async ($, on) => {
  const tasks: Task[] = [
    ...TASK_LIST,
    { id: '5', subject: 'Land #12 (the board PR)', status: 'in_progress' },
    { id: '6', subject: 'Follow up on #120', status: 'pending' },
    { id: '7', subject: 'Review #12 again', status: 'completed' },
    { id: '8', subject: 'Watch the deploy', description: `after ${PR_URL} lands`, status: 'pending' },
  ]
  const box = engine(on, tasks, JSON.stringify(board({ prs: [trackedPr] })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // gh stamps whole seconds: a merge in the command's first second counts.
  box.ghViews.set('12', mergedView(box.clock.now()))

  const ran = await $.tool.call({ tool: 'Bash', command: 'gh pr merge 12 --merge --subject "Merge pull request #12" --match-head-commit abc 2>&1 | tail -3' } as never)
  expect(box.ghCalls).toContainEqual(['gh', 'pr', 'view', '12', '--json', MERGE_FIELDS])
  const note = contextOf(ran)
  expect(note).toContain('The project board: PR #12 ("Add the board") was merged. Open tasks that name it:\n- #5 [in progress] Land #12 (the board PR)\n- #8 [pending] Watch the deploy\n')
  expect(note).not.toContain('#6 ')
  expect(note).not.toContain('#7 ')
  expect(note).toContain('Mark each one whose work is done completed now')
  expect(note).toContain('Never delete a task')
  // With the result, not as a row of its own.
  expect(box.rows()).toEqual([])
  expect((box.storedBoard()?.prs as { state: string }[])[0]?.state).toBe('MERGED')
})

test('no merge note for a PR merged before the command, one not merged, a subagent, or any other command', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const now = box.clock.now()
  // A heredoc that only names the merge: gh says it was merged a minute ago.
  box.ghViews.set('12', mergedView(now - 60_000))
  const heredoc = await $.tool.call({ tool: 'Bash', command: "cat >> notes.md <<'EOF'\nMerged with gh pr merge 12 --merge\nEOF" } as never)
  expect(box.ghCalls).toContainEqual(['gh', 'pr', 'view', '12', '--json', MERGE_FIELDS])
  expect(contextOf(heredoc)).toBe('')
  // --auto: still open after the command.
  box.ghViews.set('13', { ...prView('OPEN', ''), number: 13, mergedAt: null })
  expect(contextOf(await $.tool.call({ tool: 'Bash', command: 'gh pr merge 13 --auto --squash' } as never))).toBe('')
  // A subagent's merge and any other command: no gh call.
  const calls = box.ghCalls.length
  box.ghViews.set('14', { ...mergedView(now), number: 14 })
  expect(contextOf(await $.tool.call({ tool: 'Bash', command: 'gh pr merge 14 --merge', agentId: 'a1' } as never))).toBe('')
  expect(contextOf(await $.tool.call({ tool: 'Bash', command: 'echo hi' } as never))).toBe('')
  expect(box.ghCalls.length).toBe(calls)
  await box.clock.settle()
  expect(box.rows()).toEqual([])
})

test('a merge named by a variable reads the tracked open PRs; the one merged gets its note as a row', async ($, on) => {
  const box = engine(on, [...TASK_LIST, { id: '5', subject: 'Land #12', status: 'pending' }], JSON.stringify(board({ prs: [trackedPr] })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  box.ghViews.set(PR_URL, prView('MERGED', ''))
  const ran = await $.tool.call({ tool: 'Bash', command: 'for n in 12; do gh pr merge "$n" --merge; done' } as never)
  expect(contextOf(ran)).toBe('')
  await box.clock.settle()
  expect(box.ghCalls).toContainEqual(['gh', 'pr', 'view', PR_URL, '--json', 'number,title,state,isDraft,reviewDecision,statusCheckRollup,reviews,url'])
  expect(box.rows()).toHaveLength(1)
  expect(box.rows()[0]).toContain('PR #12 ("Add the board") was merged. Open tasks that name it:\n- #5 [pending] Land #12\n')
})

test('right after a merge command, with no task naming the PR, the note lists the tasks in progress', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  box.ghViews.set('12', mergedView(box.clock.now()))
  const note = contextOf(await $.tool.call({ tool: 'Bash', command: 'gh pr merge 12 --squash' } as never))
  expect(note).toContain('PR #12 ("Add the board") was merged. No open task names it; the tasks in progress are:\n- #2 [in progress] Build the pane\n')
  expect(note).not.toContain('#1 [pending]')
})

test("Claude's task deletes are refused before they run, in the main loop and in a subagent; other updates pass", async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const agent of [{}, { agentId: 'a1' }]) {
    const ran = (await $.tool.call({ tool: 'TaskUpdate', taskId: '3', status: 'deleted', ...agent } as never)) as { deny?: string }
    expect(ran.deny).toContain('only the person deletes them, in the board pane')
    expect(ran.deny).toContain('If work is left, keep it open')
  }
  expect(box.taskCalls.filter(c => c.status === 'deleted')).toEqual([])
  expect(box.files.has(`${TASKS}/3.json`)).toBe(true)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' } as never)
  expect(box.taskCalls).toContainEqual({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })
  await box.clock.settle()
})

const TWO_GOALS = [
  { id: 'g1', text: 'Ship stage 1', isDone: false },
  { id: 'g2', text: 'Ship stage 2', isDone: false },
]

const FILED: Task[] = [
  { id: '1', subject: '[g1] Write tests', status: 'pending' },
  { id: '2', subject: '[g2] Later work', status: 'pending' },
  { id: '3', subject: 'Old task', status: 'pending' },
  { id: '4', subject: '[no-goal] Deploy check', status: 'pending' },
]

test("while a goal is open, Claude's new task needs a goal tag, in the main loop and in a subagent; with every goal done it does not", async ($, on) => {
  const box = engine(on, FILED, JSON.stringify(board({ goals: TWO_GOALS })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const agent of [{}, { agentId: 'a1' }]) {
    const none = (await $.tool.call({ tool: 'TaskCreate', subject: 'Look into the cache', description: '', ...agent } as never)) as { deny?: string }
    expect(none.deny).toContain('did not add this task: its subject names no goal')
    expect(none.deny).toContain('Open goals of this board: g1 (the primary goal): Ship stage 1; g2 (the secondary goal): Ship stage 2.')
    const unknown = (await $.tool.call({ tool: 'TaskCreate', subject: '[g9] Elsewhere', description: '', ...agent } as never)) as { deny?: string }
    expect(unknown.deny).toContain('[g9] is no goal of this board')
  }
  expect(box.taskCalls.filter(c => c.tool === 'TaskCreate')).toEqual([])

  for (const subject of ['[g1] Build the gate', '[g2] For later', '[no-goal] Review for docs-session']) {
    const ran = (await $.tool.call({ tool: 'TaskCreate', subject, description: '' } as never)) as { deny?: string }
    expect(ran.deny).toBeUndefined()
  }
  expect(box.taskCalls.filter(c => c.tool === 'TaskCreate').map(c => c.subject)).toEqual(['[g1] Build the gate', '[g2] For later', '[no-goal] Review for docs-session'])
  await box.clock.settle()
})

test('with no goal, or every goal done, a task needs no tag', async ($, on) => {
  const box = engine(on, FILED, JSON.stringify(board({ goals: TWO_GOALS.map(g => ({ ...g, isDone: true })) })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(((await $.tool.call({ tool: 'TaskCreate', subject: 'Look into the cache', description: '' } as never)) as { deny?: string }).deny).toBeUndefined()
  expect(((await $.tool.call({ tool: 'TaskUpdate', taskId: '3', status: 'in_progress' } as never)) as { deny?: string }).deny).toBeUndefined()
  expect(box.taskCalls.map(c => c.tool)).toEqual(['TaskCreate', 'TaskUpdate'])
  await box.clock.settle()
})

test("Claude starts only tasks of the primary goal, the secondary goal or [no-goal] and keeps the tag through a rename; a secondary start comes with the reminder; completing passes, and the person's pane is not held", async ($, on) => {
  const box = engine(on, FILED, JSON.stringify(board({ goals: TWO_GOALS })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const update = async (input: Record<string, unknown>) => (await $.tool.call({ tool: 'TaskUpdate', ...input } as never)) as { deny?: string; context?: readonly string[] }

  expect((await update({ taskId: '3', status: 'in_progress' })).deny).toContain('did not start task #3: its subject names no goal')
  expect((await update({ taskId: '3', status: 'in_progress', agentId: 'a1' })).deny).toContain('did not start task #3')
  expect((await update({ taskId: '1', subject: 'Write more tests' })).deny).toContain('did not rename task #1: the new subject names no goal')
  expect(box.taskCalls).toEqual([])

  const primary = await update({ taskId: '1', status: 'in_progress' })
  expect(primary.deny).toBeUndefined()
  expect(contextOf(primary)).toBe('')
  expect(contextOf(await update({ taskId: '4', status: 'in_progress' }))).toBe('')
  // The secondary's task starts, and the result reminds Claude to go back to g1; once per start.
  const secondary = await update({ taskId: '2', status: 'in_progress' })
  expect(secondary.deny).toBeUndefined()
  expect(contextOf(secondary)).toContain('Task #2 is work of the secondary goal g2.')
  expect(contextOf(secondary)).toContain('go back to g1 as soon as one of its tasks can go on')
  expect(contextOf(await update({ taskId: '2', status: 'in_progress' }))).toBe('')
  // The tag and the start in one call.
  expect((await update({ taskId: '3', subject: '[g1] Old task', status: 'in_progress' })).deny).toBeUndefined()
  // Completing is never held.
  expect((await update({ taskId: '2', status: 'completed', subject: 'Duplicate of #1' })).deny).toBeUndefined()
  expect(box.taskCalls).toHaveLength(6)

  // The person's own task gets the primary goal's tag when they give none.
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Primary goal g1/ }))?.text).toBe('Primary goal g1: 2 open · secondary g2: 0 open · no goal: 1')
  await ui.input({ key: 'add-task-4', text: 'From the pane' })
  expect(box.taskCalls).toContainEqual({ tool: 'TaskCreate', subject: '[g1] From the pane', description: '' })
  await ui.input({ key: 'add-task-5', text: '[g2] Mine, for later' })
  expect(box.taskCalls).toContainEqual({ tool: 'TaskCreate', subject: '[g2] Mine, for later', description: '' })
  // The person's own rename is not held to a tag: the board is theirs.
  await ui.press({ key: 'task-6' })
  await ui.input({ key: 'subject-6', text: 'No tag, my call' })
  expect(box.taskCalls).toContainEqual({ tool: 'TaskUpdate', taskId: '6', subject: 'No tag, my call' })
  await ui.unmount()
  await box.clock.settle()
})

test("Claude's add_goal puts a goal at the end, marked as Claude's; the same goal twice and an empty one are refused", async ($, on) => {
  const box = engine(on, FILED, JSON.stringify(board({ goals: TWO_GOALS })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // The tool is the mod's own: the generated tool types do not name it.
  const addGoal = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<{ result?: string; deny?: string }>
  const ran = await addGoal({ tool: 'mcp__project-board__add_goal', tool_use_id: 'a1', text: ' Books in the Cites list ' })
  expect(ran.result).toContain("Added goal g3 at the end of the board's goals: Books in the Cites list.")
  expect(ran.result).toContain('The primary goal stays g1 and the secondary goal g2: g3 can be started')
  expect(box.storedBoard()?.goals).toEqual([...TWO_GOALS, { id: 'g3', text: 'Books in the Cites list', isDone: false, by: 'claude' }])
  expect(box.toasts).toContain('Claude added goal g3: Books in the Cites list')

  expect((await addGoal({ tool: 'mcp__project-board__add_goal', tool_use_id: 'a2', text: 'books in the  cites list' })).deny).toBe('Goal g3 on the board says this already: Books in the Cites list')
  expect((await addGoal({ tool: 'mcp__project-board__add_goal', tool_use_id: 'a3', text: ' ' })).deny).toBe('A goal needs words.')
  expect((box.storedBoard()?.goals as unknown[]).length).toBe(3)

  // Claude may file a task under its goal, and not start it before the goal is the primary or the secondary.
  expect(((await $.tool.call({ tool: 'TaskCreate', subject: '[g3] Ask the books API', description: '' } as never)) as { deny?: string }).deny).toBeUndefined()
  expect(((await $.tool.call({ tool: 'TaskUpdate', taskId: '5', status: 'in_progress' } as never)) as { deny?: string }).deny).toContain(
    'it is filed under g3, and the board starts tasks of the primary goal g1 (Ship stage 1) and, while every open g1 task waits, of the secondary goal g2 (Ship stage 2).',
  )

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-project' })
  expect((await ui.find({ key: 'goal-g1' }))?.text).toContain('g1 (primary, 1 open)')
  expect((await ui.find({ key: 'goal-g2' }))?.text).toContain('g2 (secondary, 1 open)')
  expect((await ui.find({ key: 'goal-g3' }))?.text).toContain('g3 (1 open, by Claude)')
  await ui.press({ key: 'goal-g3' })
  expect((await ui.find({ type: 'Text', text: /Added by Claude/ }))?.text).toBe('Added by Claude.')
  expect((await ui.find({ type: 'Text', text: /Ask the books API/ }))?.text).toContain('#5 [g3] Ask the books API')
  await ui.unmount()
  await box.clock.settle()
})

test('the person adds a PR by number and stops tracking it; Claude is told both', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.ghViews.set('12', prView('OPEN', '🟢 Approval recommended'))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-prs' })
  await ui.input({ key: 'add-pr-0', text: 'soon' })
  expect((await ui.find({ type: 'Text', text: /Not a PR/ }))?.text).toContain('soon')
  await ui.input({ key: 'add-pr-0', text: '#12' })
  expect((await ui.find({ key: 'pr-o/r-12' }))?.text).toContain('Add the board')

  await ui.press({ key: 'pr-o/r-12' })
  await ui.press({ key: 'pr-remove' })
  expect(box.storedBoard()?.prs).toEqual([])
  await box.clock.advance(3000)
  // The add and the removal share a key: the later one stands.
  expect(box.rows()[0]).toContain(`the person stopped tracking PR ${PR_URL}`)
  await ui.unmount()
})

test("Claude's note_finding puts a finding on the board; the person makes it a task", async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // The tool is the mod's own: the generated tool types do not name it.
  const noteFinding = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  const ran = await noteFinding({ tool: 'mcp__project-board__note_finding', tool_use_id: 'n1', title: 'Leak in the poll', detail: 'grows', location: 'register.tsx:160', severity: 'high' })
  expect(ran).toMatchObject({ result: 'Noted finding f1 (high) on the project board: Leak in the poll' })
  expect(await noteFinding({ tool: 'mcp__project-board__note_finding', tool_use_id: 'n2', title: ' ' })).toMatchObject({ deny: 'A finding needs a title.' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-bugs' })
  await ui.press({ key: 'finding-f1' })
  await ui.press({ key: 'finding-task' })
  expect(box.taskCalls).toContainEqual({
    tool: 'TaskCreate',
    subject: 'Leak in the poll',
    description: 'grows\n\nWhere: register.tsx:160\n\nFrom finding f1 (high) on the project board.',
  })
  expect((box.storedBoard()?.findings as Record<string, unknown>[])[0]).toMatchObject({ status: 'tasked', taskId: '5' })
  await box.clock.advance(3000)
  expect(box.rows()[0]).toContain('the person made finding f1 task #5')
  await ui.unmount()
})

test("Claude's close_finding closes a finding with its note; the person sees it and reopens it", async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const tool = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  await tool({ tool: 'mcp__project-board__note_finding', tool_use_id: 'n1', title: 'Leak in the poll', severity: 'high' })
  await tool({ tool: 'mcp__project-board__note_finding', tool_use_id: 'n2', title: 'Odd label' })
  const close = (input: Record<string, unknown>) => tool({ tool: 'mcp__project-board__close_finding', tool_use_id: 'c', ...input })

  expect(await close({ id: 'f1', outcome: 'fixed' })).toMatchObject({ deny: 'Say why it closes in note: the PR or commit that fixed it, or why it is not a bug.' })
  expect(await close({ id: 'f9', outcome: 'fixed', note: 'PR #1' })).toMatchObject({ deny: "No finding f9 is on this session's board." })
  expect(await close({ id: 'f1', outcome: 'fixed', note: 'PR #6810 merged' })).toMatchObject({
    result: "Closed finding f1 as fixed: Leak in the poll. The person sees it in the board's Bugs tab with your note and can reopen it.",
  })
  expect(await close({ id: 'f2', outcome: 'not_a_bug', note: 'the label is the API name' })).toMatchObject({ result: expect.stringContaining('Closed finding f2 as not a bug') })
  expect(await close({ id: 'f1', outcome: 'fixed', note: 'again' })).toMatchObject({ deny: 'Finding f1 is closed already (fixed).' })
  expect((box.storedBoard()?.findings as Record<string, unknown>[]).map(f => [f.id, f.status, f.closedBy, f.closeNote])).toEqual([
    ['f1', 'fixed', 'claude', 'PR #6810 merged'],
    ['f2', 'dismissed', 'claude', 'the label is the API name'],
  ])
  expect(box.toasts).toEqual(['Claude closed bug f1 as fixed: Leak in the poll', 'Claude closed bug f2 as not a bug: Odd label'])

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-bugs' })
  expect((await ui.find({ key: 'toggle-closed-findings' }))?.text).toContain('Tasked and closed  2')
  await ui.press({ key: 'toggle-closed-findings' })
  expect((await ui.find({ key: 'finding-f1' }))?.text).toContain('✓ fixed')
  await ui.press({ key: 'finding-f1' })
  expect(await ui.find({ type: 'Text', text: /· fixed by Claude / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^PR #6810 merged$/ })).toBeDefined()
  await ui.press({ key: 'finding-dismiss' })
  expect((box.storedBoard()?.findings as Record<string, unknown>[])[0]).toMatchObject({ status: 'open', taskId: null, closedBy: '', closeNote: '', closedAt: '' })
  await box.clock.advance(3000)
  expect(box.rows()[0]).toContain('the person reopened finding f1')
  await ui.unmount()
})

test('a finding made a task closes as fixed when its task is completed', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const tool = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  await tool({ tool: 'mcp__project-board__note_finding', tool_use_id: 'n1', title: 'Leak in the poll' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-bugs' })
  await ui.press({ key: 'finding-f1' })
  await ui.press({ key: 'finding-task' })
  expect((box.storedBoard()?.findings as Record<string, unknown>[])[0]).toMatchObject({ status: 'tasked', taskId: '5' })

  // Work on the task closes nothing; completing it does.
  await $.tool.call({ tool: 'TaskUpdate', taskId: '5', status: 'in_progress' } as never)
  await box.clock.settle()
  expect((box.storedBoard()?.findings as Record<string, unknown>[])[0]).toMatchObject({ status: 'tasked' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '5', status: 'completed' } as never)
  await box.clock.settle()
  expect((box.storedBoard()?.findings as Record<string, unknown>[])[0]).toMatchObject({ status: 'fixed', taskId: '5', closedBy: 'task', closeNote: 'task #5 was completed' })
  expect(box.toasts).toEqual(['Bug f1 closed as fixed: task #5 was completed.'])
  await ui.unmount()
})

const askRow = (uuid: string, id: string) => ({
  role: 'assistant' as const,
  uuid,
  text: '',
  toolUses: [
    {
      tool_use_id: id,
      tool: 'AskUserQuestion',
      input: {},
      text: 'Your questions have been answered',
      result: {
        questions: [{ question: 'One log per session?', header: 'Scope', options: [{ label: 'Per session', description: '' }, { label: 'Per project', description: '' }], multiSelect: false }],
        answers: { 'One log per session?': 'Per session' },
        annotations: {},
      },
    },
  ],
})

test('an answered question is logged by itself and stands in the definition after a compaction', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.convo.push(peerRow('r0', 'docs', 'An old note'))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.turn.start({ text: 'hi', turnId: 't0' })
  box.convo.push(askRow('r1', 'q1'))
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.storedBoard()?.decisions).toMatchObject([{ id: 'd1', question: 'One log per session?', answer: 'Per session', by: 'question' }])
  // Claude saw the answer when it came: no board note yet.
  expect(box.rows()).toEqual([])

  box.dropped.add('r1')
  await $.turn.start({ text: 'after compact', turnId: 't2' })
  expect(box.rows()[0]).toContain("The person's decisions in this session (their decision log, the record;")
  expect(box.rows()[0]).toContain('- d1 (')
  expect(box.rows()[0]).toContain('One log per session? → Per session')
})

test('log_decision asks; the person picks in the pane with words; a recorded one waits for a confirm', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const logDecision = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  expect(
    await logDecision({ tool: 'mcp__project-board__log_decision', tool_use_id: 'l1', question: 'Page size?', options: [{ label: 'Fit the pane', effect: 'no number' }, { label: '20', effect: 'fixed' }], recommendation: 'Fit the pane' }),
  ).toMatchObject({ result: expect.stringContaining('Posted decision d1') })
  expect(await logDecision({ tool: 'mcp__project-board__log_decision', tool_use_id: 'l2', question: 'Scope?', answer: 'per session', quote: 'one log per session, please' })).toMatchObject({
    result: expect.stringContaining('Logged decision d2 as recorded by you'),
  })

  // A third question, answered in chat: recorded against its id, unconfirmed.
  await logDecision({ tool: 'mcp__project-board__log_decision', tool_use_id: 'l3', question: 'Weekly restart too?', options: [{ label: 'Yes' }, { label: 'No' }] })
  expect(await logDecision({ tool: 'mcp__project-board__log_decision', tool_use_id: 'l4', id: 'd3', answer: 'Yes', quote: '2 yes' })).toMatchObject({
    result: expect.stringContaining("Recorded the person's answer to d3"),
  })
  expect((box.storedBoard()?.decisions as Record<string, unknown>[])[2]).toMatchObject({ status: 'decided', answer: 'Yes', words: '2 yes', by: 'claude', isConfirmed: false })
  expect(await logDecision({ tool: 'mcp__project-board__log_decision', tool_use_id: 'l5', id: 'd9', answer: 'x', quote: 'x' })).toMatchObject({ deny: "No decision d9 stands in this session's log." })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-decisions' })
  expect((await ui.find({ key: 'tab-decisions' }))?.text).toContain('?3')
  await ui.press({ key: 'decision-d1' })
  await ui.input({ key: 'decision-words-d1', text: 'whatever fits', kind: 'change' })
  await ui.press({ key: 'decision-pick-0' })
  expect((box.storedBoard()?.decisions as Record<string, unknown>[])[0]).toMatchObject({ status: 'decided', answer: 'Fit the pane', words: 'whatever fits', isConfirmed: true })

  await ui.press({ key: 'decision-d2' })
  await ui.press({ key: 'decision-confirm' })
  expect((box.storedBoard()?.decisions as Record<string, unknown>[])[1]).toMatchObject({ isConfirmed: true })
  // Each decision change goes at once, as its own note.
  const notes = box.rows().join('\n')
  expect(notes).toContain('the person decided d1: "Page size?" → "Fit the pane". Their words: "whatever fits"')
  expect(notes).toContain('the person confirmed decision d2: "Scope?" → "per session"')
  await ui.unmount()
})

test('the decided list is paged to what fits the pane, newest first', async ($, on) => {
  const at = '2026-12-01T01:00:00.000Z'
  const decisions = Array.from({ length: 20 }, (_, n) => ({ id: `d${n + 1}`, sourceId: '', question: '', options: [], recommendation: '', status: 'decided', answer: `rule ${n + 1}`, words: '', by: 'person', isConfirmed: true, at, decidedAt: at }))
  engine(on, TASK_LIST, JSON.stringify(board({ decisions })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // 20 rows of room less the 14 the pane draws around the list: 6 a page.
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, scroll: { offset: 0, bodyRows: 20 } } })
  await ui.press({ key: 'tab-decisions' })
  const shown = async () => (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '').filter(k => /^decision-d\d+$/.test(k))
  expect(await shown()).toEqual(['decision-d20', 'decision-d19', 'decision-d18', 'decision-d17', 'decision-d16', 'decision-d15'])
  expect((await ui.find({ type: 'Text', text: /of 4$/ }))?.text).toBe('1 of 4')
  await ui.press({ key: 'decisions-older' })
  await ui.press({ key: 'decisions-older' })
  await ui.press({ key: 'decisions-older' })
  expect(await shown()).toEqual(['decision-d2', 'decision-d1'])
  // Past the last page it stays on the last.
  await ui.press({ key: 'decisions-older' })
  expect(await shown()).toEqual(['decision-d2', 'decision-d1'])
  await ui.unmount()
})

const PLAN = '/cfg/plans/swirling-plan.md'

test('the plan plan mode wrote shows under the goals; an edit saves it and Claude is told', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.write(PLAN, '# Plan\n\n- step one\n')
  box.convo.push({ role: 'assistant', uuid: 'r1', text: '', toolUses: [{ tool_use_id: 'x1', tool: 'ExitPlanMode', input: {}, text: 'approved', result: { plan: '# Plan', isAgent: false, filePath: PLAN } }] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.storedBoard()?.plan).toEqual({ path: PLAN, by: 'plan-mode' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-project' })
  expect((await ui.find({ type: 'Text', text: /from plan mode/ }))?.text).toContain('Plan')
  await ui.press({ key: 'plan-edit' })
  await ui.input({ key: 'plan-text', text: '# Plan\n\n- step one\n- step two\n' })
  expect(box.files.get(PLAN)).toBe('# Plan\n\n- step one\n- step two\n')
  await box.clock.advance(3000)
  expect(box.rows()[0]).toContain(`the person edited the plan ${PLAN} in the board pane (1 lines added, 0 removed); read it again before you go on`)
  await ui.unmount()
})

test('a plan changed on disk while open in the editor is not overwritten', async ($, on) => {
  const box = engine(on, TASK_LIST, JSON.stringify(board({ plan: { path: PLAN, by: 'person' } })))
  box.write(PLAN, 'first')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-project' })
  await ui.press({ key: 'plan-edit' })
  // Claude rewrites the plan meanwhile.
  box.write(PLAN, 'claude rewrote it')
  await ui.input({ key: 'plan-text', text: 'my edit' })
  expect(box.files.get(PLAN)).toBe('claude rewrote it')
  expect((await ui.find({ type: 'Text', text: /changed since you opened it/ }))?.text).toContain('was not saved')
  await ui.unmount()
})

test('the person links a markdown file as the plan; Claude gets it in the definition', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.write('/home/notes/plan.md', '# Mine')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-project' })
  await ui.input({ key: 'plan-path', text: '~/notes/missing.md' })
  expect((await ui.find({ type: 'Text', text: /No file at/ }))?.text).toContain('/home/notes/missing.md')
  await ui.input({ key: 'plan-path', text: '~/notes/plan.md' })
  expect(box.storedBoard()?.plan).toEqual({ path: '/home/notes/plan.md', by: 'person' })
  await box.clock.advance(3000)
  // A linked plan is the person's: the definition goes and states it.
  expect(box.rows()[0]).toContain('Plan: /home/notes/plan.md (the person keeps it under the goals; read it for the steps and follow it)')
  await ui.unmount()
})

const AGENT_PR = 'https://github.com/example-org/example-app/pull/77'

test("a subagent's gh pr create puts its PR on the board as the agent's; the Subagents tab shows its goal and report", async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.ghViews.set(AGENT_PR, { url: AGENT_PR, number: 77, title: 'Worker PR', state: 'OPEN', isDraft: false, reviewDecision: '', statusCheckRollup: [], reviews: [] })
  // History at the first read: an old finished agent is recorded, not read.
  box.convo.push({ role: 'assistant', uuid: 'r0', text: '', toolUses: [{ tool_use_id: 'c0', tool: 'Agent', input: { description: 'Old work', prompt: 'x' }, agentId: 'a0', text: 'done' }] })
  box.agentConvos.set('a0', [{ role: 'assistant', uuid: 'a0-r1', text: '', toolUses: [{ tool_use_id: 'b0', tool: 'Bash', input: { command: 'gh pr create' }, text: 'https://github.com/example-org/example-app/pull/1\n' }] }])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'first', turnId: 't0' })
  await box.clock.settle()
  expect((box.storedBoard()?.agents as Record<string, unknown>[])[0]).toMatchObject({ id: 'a0', description: 'Old work', isRead: true })
  expect(box.storedBoard()?.prs).toEqual([])

  box.convo.push({
    role: 'assistant',
    uuid: 'r1',
    text: '',
    toolUses: [{ tool_use_id: 'c1', tool: 'Agent', input: { description: 'Fix the pull', prompt: 'Fix the pull and open a PR', subagent_type: 'general-purpose', model: 'opus' }, agentId: 'a1', text: 'Opened #77' }],
  })
  box.agentConvos.set('a1', [{ role: 'assistant', uuid: 'a1-r1', text: '', toolUses: [{ tool_use_id: 'b1', tool: 'Bash', input: { command: 'gh pr create --fill' }, text: `${AGENT_PR}\n` }] }])
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await box.clock.settle()

  expect((box.storedBoard()?.prs as Record<string, unknown>[])[0]).toMatchObject({ url: AGENT_PR, agentId: 'a1', title: 'Worker PR', state: 'OPEN' })
  expect((box.storedBoard()?.agents as Record<string, unknown>[])[1]).toMatchObject({ id: 'a1', description: 'Fix the pull', status: 'completed', model: 'opus', isRead: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-prs' })
  expect((await ui.find({ key: 'pr-example-org/example-app-77' }))?.text).toContain('by Fix the pull')
  await ui.press({ key: 'tab-agents' })
  await ui.press({ key: 'toggle-finished-agents' })
  expect((await ui.find({ key: 'agent-a1' }))?.text).toContain('1 PR')
  expect((await ui.find({ key: 'agent-a0' }))?.text).toContain('Old work')
  await ui.press({ key: 'agent-a1' })
  expect((await ui.find({ type: 'Text', text: /#77 Worker PR/ }))?.text).toBe('#77 Worker PR')
  expect(await ui.find({ type: 'Markdown', text: /Fix the pull and open a PR/ })).toBeDefined()
  await ui.unmount()
})

test("a running agent from the engine's list shows as running and takes a message; once it leaves the list it has ended", async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.agentList.push({ id: 'a2', description: 'Watch CI', type: 'Explore', status: 'running', model: 'sonnet', tokenCount: 12345 })
  box.agentConvos.set('a2', [])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-agents' })
  expect((await ui.find({ key: 'agent-a2' }))?.text).toContain('12.3k tokens')
  expect((await ui.find({ key: 'tab-agents' }))?.text).toContain('Subagents 1')
  await ui.press({ key: 'agent-a2' })
  await ui.input({ key: 'agent-message-a2', text: 'Stop after this check.' })
  expect(box.sends).toHaveLength(1)
  expect(box.sends[0]?.text).toBe('Stop after this check.')
  await ui.press({ key: 'agent-back' })

  box.agentList.length = 0
  await ui.press({ key: 'refresh-agents' })
  expect((box.storedBoard()?.agents as Record<string, unknown>[])[0]).toMatchObject({ id: 'a2', status: 'ended', isRead: true })
  expect(await ui.find({ key: 'agent-a2' })).toBeUndefined()
  await ui.unmount()
})

test('at its first turn a session is told once what the board\'s tools are for', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.allRows()).toHaveLength(1)
  expect(box.allRows()[0]).toContain('load them with ToolSearch (select:mcp__project-board__log_decision,mcp__project-board__note_finding)')
  expect(box.allRows()[0]).toContain('every time you ask the person to decide something')
  expect(box.storedBoard()?.isToolsNoteSent).toBe(true)
  await $.turn.start({ text: 'again', turnId: 't2' })
  expect(box.allRows()).toHaveLength(1)
})

test('opening the PRs tab reads the subagents first, so a PR a running agent opened since the turn shows', async ($, on) => {
  const box = engine(on, TASK_LIST)
  const url = 'https://github.com/example-org/example-app/pull/88'
  box.ghViews.set(url, { url, number: 88, title: 'Late PR', state: 'OPEN', isDraft: false, reviewDecision: '', statusCheckRollup: [], reviews: [] })
  box.agentList.push({ id: 'a5', description: 'Long worker', type: 'general-purpose', status: 'running' })
  box.agentConvos.set('a5', [])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await box.clock.settle()
  expect(box.storedBoard()?.prs).toEqual([])
  // The running agent opens a PR after the turn started.
  box.agentConvos.get('a5')?.push({ role: 'assistant', uuid: 'a5-r1', text: '', toolUses: [{ tool_use_id: 'b5', tool: 'Bash', input: { command: 'gh pr create' }, text: `${url}\n` }] })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-prs' })
  expect((await ui.find({ key: 'pr-example-org/example-app-88' }))?.text).toContain('by Long worker')
  await ui.unmount()
})

const MINUTE = 60_000

// A turn's end as the engine raises it: the main loop's, or a subagent's with its id.
const endTurn = (turnId: string, agentId?: string) => ({
  turnId,
  answer: '',
  durationMs: 1,
  isAborted: false,
  reason: 'answer' as const,
  ...(agentId !== undefined ? { agentId } : {}),
})

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

test('a main loop idle for the wait with open tasks and no subagent at work is told to go on, once per set of open tasks', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start(START)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete(endTurn('t1'))
  await box.clock.advance(10 * MINUTE - 1)
  expect(box.submits).toEqual([])
  await box.clock.advance(1)
  expect(box.submits).toHaveLength(1)
  expect(box.submits[0]).toContain('idle for 10 minutes, with no turn and no subagent running, and 3 tasks are still open:')
  expect(box.submits[0]).toContain('- #2 [in progress] Build the pane')
  expect(box.submits[0]).toContain('Leave a task that waits on the person')

  // The nudged turn runs and ends with the same open tasks: no second nudge.
  await $.turn.start({ text: '', turnId: 't2' })
  await $.turn.complete(endTurn('t2'))
  await box.clock.advance(20 * MINUTE)
  expect(box.submits).toHaveLength(1)

  // The work moved a task: the next idle wait nudges again.
  await $.turn.start({ text: '', turnId: 't3' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })
  await $.turn.complete(endTurn('t3'))
  await box.clock.advance(10 * MINUTE)
  expect(box.submits).toHaveLength(2)
})

test('with a primary and a secondary goal open, the idle nudge names their order', async ($, on) => {
  const box = engine(on, FILED, JSON.stringify(board({ goals: TWO_GOALS })))
  await $.session.start(START)
  await box.clock.advance(10 * MINUTE)
  expect(box.submits).toHaveLength(1)
  expect(box.submits[0]).toContain('the tasks of the primary goal g1 first')
  expect(box.submits[0]).toContain('work on the tasks of the secondary goal g2, and go back to g1')
})

test('a new process of the session waits at the prompt: the wait runs from its start, no turn needed', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start(START)
  await box.clock.advance(10 * MINUTE - 1)
  expect(box.submits).toEqual([])
  await box.clock.advance(1)
  expect(box.submits).toHaveLength(1)
})

test('a turn that starts before the wait ends stops it', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start(START)
  await box.clock.advance(5 * MINUTE)
  await $.turn.start({ text: 'a long one', turnId: 't1' })
  await box.clock.advance(30 * MINUTE)
  expect(box.submits).toEqual([])
})

test('after a restart, subagents the board saw at work that the new process does not list at work are told to Claude once and marked ended; the nudge memory starts over', async ($, on) => {
  const agents = [
    { id: 'a1', description: 'Review the pull', type: 'Explore', status: 'running' },
    { id: 'a2', description: 'Write the docs', type: 'general-purpose', status: 'completed' },
    { id: 'a3', description: 'Remote build', type: 'general-purpose', status: 'running' },
  ]
  // The process before nudged for these open tasks already.
  const box = engine(on, TASK_LIST, JSON.stringify(board({ version: 2, agents, nudgedFor: '1:pending,2:in_progress,4:pending' })))
  box.agentList.push({ id: 'a3', description: 'Remote build', type: 'general-purpose', status: 'running' })
  await $.session.start(START)
  const told = () => box.rows().filter(text => text.includes('process started again'))
  expect(told()).toHaveLength(1)
  expect(told()[0]).toContain('- "Review the pull" (Explore, agent a1)')
  expect(told()[0]).not.toContain('Write the docs')
  expect(told()[0]).not.toContain('Remote build')
  expect((box.storedBoard()?.agents as { id: string; status: string }[]).find(a => a.id === 'a1')?.status).toBe('ended')

  // A reload raises session.start again: nothing is told twice.
  await $.session.start(START)
  expect(told()).toHaveLength(1)

  // The remote build at work holds the nudge; once it ended, the open tasks the
  // process before was nudged for are nudged again.
  box.agentList.splice(0, 1, { id: 'a3', description: 'Remote build', type: 'general-purpose', status: 'completed' })
  await box.clock.advance(10 * MINUTE)
  expect(box.submits).toHaveLength(1)
})

test('a reload in the middle of a turn keeps the main loop busy', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start(START)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete(endTurn('t1'))
  await $.turn.start({ text: 'a long one', turnId: 't2' })
  // A reload raises session.start again; the turn still runs.
  await $.session.start(START)
  await box.clock.advance(30 * MINUTE)
  expect(box.submits).toEqual([])
  // A decision change while it runs asks for no turn.
  const logDecision = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  await logDecision({ tool: 'mcp__project-board__log_decision', tool_use_id: 'w1', question: 'Question 1?', options: [{ label: 'A' }, { label: 'B' }] })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-decisions' })
  await ui.press({ key: 'decision-d1' })
  await ui.press({ key: 'decision-pick-0' })
  expect(box.rows().at(-1)).toContain('the person decided d1')
  expect(box.submits).toEqual([])
  await ui.unmount()
})

test("a subagent's turn end leaves a running main turn busy; a subagent at work holds the nudge, a parked one does not", async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start(START)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete(endTurn('s1', 'a1'))
  await box.clock.advance(30 * MINUTE)
  expect(box.submits).toEqual([])

  // The main turn ends while a background agent works: the wait passes with no nudge.
  box.agentList.push({ id: 'a2', description: 'Background build', type: 'general-purpose', status: 'running' })
  await $.turn.complete(endTurn('t1'))
  await box.clock.advance(10 * MINUTE)
  expect(box.submits).toEqual([])

  // The build ended and a teammate is parked between turns: the next wait nudges.
  box.agentList.splice(0, box.agentList.length, { id: 'a2', description: 'Background build', type: 'general-purpose', status: 'completed' }, { id: 'a3', description: 'Teammate', type: 'general-purpose', status: 'idle' })
  await box.clock.advance(10 * MINUTE)
  expect(box.submits).toHaveLength(1)
})

test('a session with no open task is not nudged', async ($, on) => {
  const box = engine(on, [{ id: '1', subject: 'Done', status: 'completed' }])
  await $.session.start(START)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete(endTurn('t1'))
  await box.clock.advance(30 * MINUTE)
  expect(box.submits).toEqual([])
})

test('idle_nudge_minutes 0 turns the nudge off', { options: { idle_nudge_minutes: 0 } }, async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start(START)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete(endTurn('t1'))
  await box.clock.advance(60 * MINUTE)
  expect(box.submits).toEqual([])
})

test('a new idle period waits the full time again: a turn in between starts the wait over', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start(START)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete(endTurn('t1'))
  await box.clock.advance(5 * MINUTE)
  await $.turn.start({ text: 'more', turnId: 't2' })
  await $.turn.complete(endTurn('t2'))
  // 11 minutes after the first turn ended, 6 after the second: no nudge yet.
  await box.clock.advance(6 * MINUTE)
  expect(box.submits).toEqual([])
  await box.clock.advance(4 * MINUTE)
  expect(box.submits).toHaveLength(1)
})

test('a decision change in the pane goes at once and starts one turn in an idle session, none in a busy one', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start(START)
  const logDecision = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  const ask = (n: number) => logDecision({ tool: 'mcp__project-board__log_decision', tool_use_id: `w${n}`, question: `Question ${n}?`, options: [{ label: 'A' }, { label: 'B' }] })
  await ask(1)
  await ask(2)
  await ask(3)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-decisions' })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete(endTurn('t1'))
  await ui.press({ key: 'decision-d1' })
  await ui.press({ key: 'decision-pick-0' })
  // The note went without the 3 s wait, and one turn was asked for.
  expect(box.rows().at(-1)).toContain('the person decided d1: "Question 1?" → "A"')
  expect(box.submits).toEqual(['Decision d1 changed on the board (the board note says how). Say in a line or two what it changes for the work, then go on.'])
  // A second press before that turn starts rides along with it.
  await ui.press({ key: 'decision-d2' })
  await ui.press({ key: 'decision-pick-1' })
  expect(box.rows().at(-1)).toContain('the person decided d2')
  expect(box.submits).toHaveLength(1)
  // While a turn runs, the note goes and no turn is asked for.
  await $.turn.start({ text: '', turnId: 't2' })
  await ui.press({ key: 'decision-d3' })
  await ui.press({ key: 'decision-pick-0' })
  expect(box.rows().at(-1)).toContain('the person decided d3')
  expect(box.submits).toHaveLength(1)
  // Idle again: the next change asks for a turn again.
  await $.turn.complete(endTurn('t2'))
  await ui.press({ key: 'decision-d1' })
  await ui.press({ key: 'decision-reopen' })
  expect(box.submits).toHaveLength(2)
  await ui.unmount()
})

test('a confirm sends its note at once and starts no turn in an idle session', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start(START)
  const logDecision = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  await logDecision({ tool: 'mcp__project-board__log_decision', tool_use_id: 'c1', question: 'Scope?', answer: 'per session', quote: 'one log per session, please' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-decisions' })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete(endTurn('t1'))
  await ui.press({ key: 'decision-d1' })
  await ui.press({ key: 'decision-confirm' })
  expect((box.storedBoard()?.decisions as Record<string, unknown>[])[0]).toMatchObject({ isConfirmed: true })
  // The note went without the 3 s wait; the idle session was asked for no turn.
  expect(box.rows().at(-1)).toContain('the person confirmed decision d1: "Scope?" → "per session"')
  expect(box.submits).toEqual([])
  await ui.unmount()
})

test('the definition gives decisions_in_full decisions in full, the earlier ones in short; a search by id gives one in full, with its options', { options: { decisions_in_full: 1 } }, async ($, on) => {
  const at = '2026-12-01T01:00:00.000Z'
  const long = `${'why '.repeat(50)}end?`
  const decisions = [1, 2, 3].map(n => ({ id: `d${n}`, sourceId: '', question: n === 1 ? long : `Question ${n}?`, options: n === 1 ? [{ label: 'answer 1', effect: 'does one' }] : [], recommendation: '', status: 'decided', answer: `answer ${n}`, words: '', by: 'person', isConfirmed: true, at, decidedAt: `2026-12-01T01:00:0${n}.000Z` }))
  const box = engine(on, TASK_LIST, JSON.stringify(board({ name: 'N', decisions: decisions.map(d => ({ ...d, question: d.id === 'd3' ? long : d.question })) })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.turn.start({ text: 'hi', turnId: 't0' })
  const told = box.rows().join('\n')
  expect(told).toContain('- 3 decisions in the log; the newest are below.')
  expect(told).toContain(`- d1 (2026-12-01): ${long.slice(0, 100)}… → answer 1`)
  expect(told).toContain('- d2 (2026-12-01): Question 2? → answer 2')
  expect(told).toContain(`- d3 (2026-12-01): ${long} → answer 3`)

  const search = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<{ result?: string }>
  const found = await search({ tool: 'mcp__project-board__search_decisions', tool_use_id: 's1', query: 'd1' })
  expect(found.result).toContain('1 decision holds "d1":')
  expect(found.result).toContain(`${long} → answer 1\n  Options:\n  - answer 1: does one`)
  expect(found.result).not.toContain('Question 2?')
  // A search by words gives the line alone.
  const byWords = await search({ tool: 'mcp__project-board__search_decisions', tool_use_id: 's2', query: 'answer 1' })
  expect(byWords.result).not.toContain('Options:')
})

test('a decided note cuts a long question, keeps the answer and the words whole, and says where the rest is', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const logDecision = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  const long = `${'Context of the choice. '.repeat(20)}Which one?`
  await logDecision({ tool: 'mcp__project-board__log_decision', tool_use_id: 'l1', question: long, options: [{ label: 'The first one', effect: 'x' }, { label: 'B' }] })
  const words = `${'my reasons '.repeat(30)}done`
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-decisions' })
  await ui.press({ key: 'decision-d1' })
  await ui.input({ key: 'decision-words-d1', text: words, kind: 'change' })
  await ui.press({ key: 'decision-pick-0' })
  const note = box.rows().find(row => row.includes('the person decided d1')) ?? ''
  expect(note).toContain(`the person decided d1: "${long.slice(0, 200)}…" → "The first one". Their words: "${words}" (search_decisions with d1 gives the question in full)`)
  expect(note).not.toContain(long)
  await ui.unmount()
})

test('search_findings: words over every field, an id in full, deferred; an empty query is refused', async ($, on) => {
  const at = '2026-12-01T01:00:00.000Z'
  const findings = [
    { id: 'f1', title: 'Leak in the poll', detail: 'grows by 1 MB an hour', location: 'a.ts:3', severity: 'high', status: 'open', taskId: null, by: 'claude', at, closedBy: '', closeNote: '', closedAt: '' },
    { id: 'f2', title: 'Old poll bug', detail: '', location: '', severity: 'low', status: 'fixed', taskId: null, by: 'person', at, closedBy: 'claude', closeNote: 'PR #4', closedAt: at },
  ]
  engine(on, TASK_LIST, JSON.stringify(board({ findings })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const search = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  expect(await search({ tool: 'mcp__project-board__search_findings', tool_use_id: 's1', query: 'poll' })).toEqual({
    result: '2 findings hold "poll":\n- f1 [open; high; noted 2026-12-01 by Claude] Leak in the poll at a.ts:3\n- f2 [fixed; low; noted 2026-12-01 by the person] Old poll bug',
  })
  expect(await search({ tool: 'mcp__project-board__search_findings', tool_use_id: 's2', query: 'f1' })).toEqual({
    result: '1 finding holds "f1":\n- f1 [open; high; noted 2026-12-01 by Claude] Leak in the poll at a.ts:3\n  Detail: grows by 1 MB an hour',
  })
  expect(await search({ tool: 'mcp__project-board__search_findings', tool_use_id: 's3', query: 'deploy' })).toEqual({ result: 'No finding on this session\'s board holds every word of "deploy".' })
  expect(await search({ tool: 'mcp__project-board__search_findings', tool_use_id: 's4', query: ' ' })).toEqual({ deny: 'Give the words to search for, or the id of a finding (f12).' })
})

const TIMINGS = `${CONFIG}/plugins/data/project-board/timings/${SID}.json`

test('with the timings option on, the board writes its sums once a minute: labels, counts, ms and sizes, no text', { options: { timings: true } }, async ($, on) => {
  const decisions = [{ id: 'd1', sourceId: '', question: 'Secret plan?', options: [], recommendation: '', status: 'decided', answer: 'Hidden answer', words: '', by: 'person', isConfirmed: true, at: '2026-12-01T01:00:00.000Z', decidedAt: '2026-12-01T01:00:00.000Z' }]
  const box = engine(on, TASK_LIST, JSON.stringify(board({ name: 'Private name', decisions })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.turn.start({ text: 'hi', turnId: 't0' })
  await box.clock.advance(60_000)
  const text = box.files.get(TIMINGS) ?? ''
  const file = JSON.parse(text) as { sessionId: string; boardVersion: string; ops: Record<string, { n: number; ms: number; size: number; maxSize: number }> }
  expect(file.sessionId).toBe(SID)
  expect(file.boardVersion).toBe(BOARD_VERSION)
  const definition = box.definitionRows().map(row => row.message.content.map(b => String((b as { text?: string }).text)).join(''))
  expect(file.ops['note.definition']).toMatchObject({ n: 1, size: definition[0]?.length })
  expect(file.ops['note.tools']?.n).toBe(1)
  for (const label of ['turn.start', 'scan', 'sync', 'board.write', 'requests.poll', 'tasks.poll']) expect(file.ops[label]?.n ?? 0).toBeGreaterThan(0)
  expect(file.ops['board.write']?.maxSize).toBeGreaterThan(0)
  // The timer runs: a turn's start took some time, and the total is at least the longest.
  expect(file.ops['turn.start']?.ms ?? 0).toBeGreaterThan(0)
  expect(file.ops['turn.start']?.ms ?? 0).toBeGreaterThanOrEqual((file.ops['turn.start'] as unknown as { maxMs: number }).maxMs)
  // The window starts with the board, by the engine's clock: one minute before this write.
  expect(Date.parse((file as unknown as { at: string }).at) - Date.parse((file as unknown as { since: string }).since)).toBe(60_000)
  // Counts, times and sizes only: nothing of the board's or the conversation's text.
  for (const secret of ['Private name', 'Secret plan', 'Hidden answer', 'hi']) expect(text.includes(secret)).toBe(false)
  expect(Object.keys(file).sort()).toEqual(['at', 'boardVersion', 'ops', 'sessionId', 'since'])
})

test('with the timings option off (the default), no timings file is written', async ($, on) => {
  const box = engine(on, TASK_LIST, JSON.stringify(board({ name: 'N' })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.turn.start({ text: 'hi', turnId: 't0' })
  await box.clock.advance(120_000)
  expect(box.files.has(TIMINGS)).toBe(false)
  expect(box.writes.some(([path]) => path.includes('/timings/'))).toBe(false)
})

test("search_decisions answers from the session's log; an empty query is refused", async ($, on) => {
  const at = '2026-12-01T10:00:00.000Z'
  const decisions = [{ id: 'd1', sourceId: '', question: 'Decision log scope?', options: [], recommendation: '', status: 'decided', answer: 'Per project', words: '', by: 'question', isConfirmed: true, at, decidedAt: at }]
  engine(on, TASK_LIST, JSON.stringify(board({ decisions })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const search = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  expect(await search({ tool: 'mcp__project-board__search_decisions', tool_use_id: 's1', query: 'scope' })).toMatchObject({
    result: "1 decision holds \"scope\":\n- d1 [decided; the person's answer to a question; 2026-12-01] Decision log scope? → Per project",
  })
  expect(await search({ tool: 'mcp__project-board__search_decisions', tool_use_id: 's2', query: 'deploy' })).toMatchObject({ result: expect.stringContaining("No decision in this session's log or the project log of repo") })
  expect(await search({ tool: 'mcp__project-board__search_decisions', tool_use_id: 's3', query: ' ' })).toMatchObject({ deny: 'Give the words to search for.' })
})


const PROJECT_KEY = 'decisions:/repo/.git'
const AT = '2026-12-01T10:00:00.000Z'
const sessionDecision = (id: string, by: string, isConfirmed: boolean) => ({
  id,
  sourceId: by === 'question' ? `q-${id}#0` : '',
  question: `Question ${id}?`,
  options: [],
  recommendation: '',
  status: 'decided',
  answer: `Answer ${id}`,
  words: '',
  by,
  isConfirmed,
  at: AT,
  decidedAt: AT,
  movedTo: '',
})
const projectDecision = (id: string, isPinned: boolean, status = 'decided') => ({
  id,
  question: `Project ${id}?`,
  options: [],
  recommendation: '',
  answer: `Yes ${id}`,
  words: '',
  by: 'person',
  status,
  isPinned,
  fromSession: 'other-session',
  sourceId: '',
  at: AT,
  decidedAt: AT,
})

test('a confirmed decision moves to the project log; one Claude recorded and nobody confirmed cannot', async ($, on) => {
  const box = engine(on, TASK_LIST, JSON.stringify(board({ name: 'lead', decisions: [sessionDecision('d1', 'question', true), sessionDecision('d2', 'claude', false)] })))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-decisions' })
  expect((await ui.find({ type: 'Text', text: /Project · repo/ }))?.text).toContain('Project · repo')
  await ui.press({ key: 'decision-d2' })
  expect(await ui.find({ key: 'decision-to-project' })).toBeUndefined()
  await ui.press({ key: 'decision-back' })
  await ui.press({ key: 'decision-d1' })
  await ui.press({ key: 'decision-to-project' })
  expect(box.store.get(PROJECT_KEY)).toMatchObject({ format: 1, repo: 'repo', decisions: [{ id: 'p1', question: 'Question d1?', answer: 'Answer d1', isPinned: false, fromSession: 'lead', sourceId: 'q-d1#0' }] })
  expect((box.storedBoard()?.decisions as Record<string, unknown>[])[0]).toMatchObject({ id: 'd1', movedTo: 'p1' })
  expect(box.rows().at(-1)).toContain('the person moved decision d1 to the project log of repo as p1 (not pinned)')
  await ui.unmount()
})

test('a pin reaches Claude; so does a pin or an unpin made in another session, at the next turn', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.putStore(PROJECT_KEY, { format: 1, repo: 'repo', decisions: [projectDecision('p1', false), projectDecision('p2', false)] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.rows()).toEqual([])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-decisions' })
  await ui.press({ key: 'project-p1' })
  await ui.press({ key: 'project-pin' })
  expect(box.rows().at(-1)).toContain("The person's pinned project decisions for repo changed")
  expect(box.rows().at(-1)).toContain('- pinned p1 (2026-12-01): Project p1? → Yes p1')
  // Another session pins p2 and withdraws p1.
  box.putStore(PROJECT_KEY, { format: 1, repo: 'repo', decisions: [projectDecision('p1', true, 'withdrawn'), projectDecision('p2', true)] })
  await $.turn.start({ text: 'next', turnId: 't2' })
  // The first turn since the pins: the definition states them, and names the one gone.
  expect(box.rows().at(-1)).toContain('- p2 (2026-12-01): Project p2? → Yes p2')
  expect(box.rows().at(-1)).toContain('- no longer pinned or withdrawn: p1')
  // Then another session unpins p2: a pin note says so.
  box.putStore(PROJECT_KEY, { format: 1, repo: 'repo', decisions: [projectDecision('p1', true, 'withdrawn'), projectDecision('p2', false)] })
  await $.turn.start({ text: 'later', turnId: 't2b' })
  expect(box.rows().at(-1)).toContain("The person's pinned project decisions for repo changed")
  expect(box.rows().at(-1)).toContain('- no longer pinned or withdrawn: p2')
  // Nothing changed since: no note.
  const notes = box.rows().length
  await $.turn.start({ text: 'again', turnId: 't3' })
  expect(box.rows()).toHaveLength(notes)
  await ui.unmount()
})

test('pinned project decisions are stated in the definition and come back after a compaction', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.putStore(PROJECT_KEY, { format: 1, repo: 'repo', decisions: [projectDecision('p1', true)] })
  box.convo.push(peerRow('r0', 'docs', 'An old note'))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.rows()[0]).toContain("The person's pinned project decisions for repo (shared by every session of the project; follow them, and ask before going against one):")
  expect(box.rows()[0]).toContain('- p1 (2026-12-01): Project p1? → Yes p1')
  box.dropped.add(String(box.definitionRows()[0]?.uuid))
  box.dropped.add('r0')
  await $.turn.start({ text: 'after compact', turnId: 't2' })
  expect(box.definitionRows()).toHaveLength(2)
  expect(box.rows().at(-1)).toContain('- p1 (2026-12-01): Project p1? → Yes p1')
})

test('another session writing between the read and the write: the change is made again on the new log, nothing lost', async ($, on) => {
  const box = engine(on, TASK_LIST, JSON.stringify(board({ name: 'lead', decisions: [sessionDecision('d1', 'question', true)] })))
  box.putStore(PROJECT_KEY, { format: 1, repo: 'repo', decisions: [projectDecision('p1', false)] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-decisions' })
  await ui.press({ key: 'decision-d1' })
  box.storeHooks.beforeSet = () => box.putStore(PROJECT_KEY, { format: 1, repo: 'repo', decisions: [projectDecision('p1', false), projectDecision('p2', false)] })
  await ui.press({ key: 'decision-to-project' })
  expect((box.store.get(PROJECT_KEY) as { decisions: { id: string }[] }).decisions.map(d => d.id)).toEqual(['p1', 'p2', 'p3'])
  expect((box.storedBoard()?.decisions as Record<string, unknown>[])[0]).toMatchObject({ movedTo: 'p3' })
  await ui.unmount()
})

test('a project log a later board wrote is left as it is; a failed read sends nothing', async ($, on) => {
  const box = engine(on, TASK_LIST, JSON.stringify(board({ decisions: [sessionDecision('d1', 'question', true)] })))
  const newer = { format: 2, repo: 'repo', decisions: [{ ...projectDecision('p1', true), extra: 'kept' }] }
  box.putStore(PROJECT_KEY, newer)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'tab-decisions' })
  expect((await ui.find({ type: 'Text', text: /written by a newer board/ }))?.text).toContain('/reload-plugins')
  await ui.press({ key: 'decision-d1' })
  expect(await ui.find({ key: 'decision-to-project' })).toBeUndefined()
  expect(box.store.get(PROJECT_KEY)).toEqual(newer)
  await ui.unmount()
})

test('a session told of a pin is told nothing when the store cannot be read: no "withdrawn" note', async ($, on) => {
  const told = engine(on, TASK_LIST)
  told.putStore(PROJECT_KEY, { format: 1, repo: 'repo', decisions: [projectDecision('p1', true)] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const sent = told.rows().length
  expect(told.rows().join('\n')).toContain('p1 (2026-12-01): Project p1? → Yes p1')
  told.storeHooks.failGet = true
  await $.turn.start({ text: 'next', turnId: 't2' })
  expect(told.rows()).toHaveLength(sent)
})

test('search_decisions finds project decisions too, marked with the project and whether pinned', async ($, on) => {
  const box = engine(on, TASK_LIST)
  box.putStore(PROJECT_KEY, { format: 1, repo: 'repo', decisions: [projectDecision('p1', true)] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const search = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  expect(await search({ tool: 'mcp__project-board__search_decisions', tool_use_id: 's1', query: 'project p1' })).toMatchObject({
    result: '1 decision holds "project p1":\n- p1 [project repo, pinned; decided; written by the person; 2026-12-01] Project p1? → Yes p1',
  })
})

// The kit raises no pane close, so "closed by hand stays closed" (the ui.close
// hook) is not covered here.
test('the pane the person had open comes back at their next turn after a reload closed it', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.command.run({ command: 'board', args: '' } as never)
  expect(box.pane.opens).toBe(1)
  // A reload closed it.
  box.pane.isPlaced = false
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.pane.opens).toBe(2)
  // Placed: nothing to do.
  await $.turn.start({ text: 'again', turnId: 't2' })
  expect(box.pane.opens).toBe(2)
})

test('a pane the person never opened is not opened at a turn', async ($, on) => {
  const box = engine(on, TASK_LIST)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  box.pane.isPlaced = false
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(box.pane.opens).toBe(0)
})

// The board CLI's requests: files in the board folder, answered by receipts.
const DATA = `${CONFIG}/plugins/data/project-board`
const REQUESTS = `${DATA}/requests/${SID}`
const RECEIPTS = `${DATA}/receipts/${SID}`
const PRESENCE = `${DATA}/presence/${SID}.json`
type Box = ReturnType<typeof engine>
const ask = (box: Box, id: string, body: Record<string, unknown>) => box.write(`${REQUESTS}/${id}.json`, JSON.stringify({ id, ...body, by: 'coordinator' }))
const receiptOf = (box: Box, id: string) => JSON.parse(box.files.get(`${RECEIPTS}/${id}.json`) ?? 'null') as Record<string, unknown> | null
const coordinatorRows = (box: Box) => box.rows().filter(row => row.includes(COORDINATOR_HEADER))
const SHIP = { id: 'g1', text: 'Ship', isDone: false }

test('with coordinator changes off, a board CLI request is refused by receipt and changes nothing; the presence file says so', async ($, on) => {
  const box = engine(on, TASK_LIST, JSON.stringify(board({ goals: [SHIP] })))
  await $.session.start(START)
  expect(JSON.parse(box.files.get(PRESENCE) ?? 'null')).toMatchObject({ sessionId: SID, boardVersion: BOARD_VERSION, coordinatorChanges: false })
  ask(box, 'r1', { kind: 'goal.add', text: 'Captions' })
  await box.clock.advance(3000)
  expect(receiptOf(box, 'r1')).toMatchObject({ requestId: 'r1', sessionId: SID, kind: 'goal.add', status: 'refused', reason: COORDINATOR_OFF, boardVersion: BOARD_VERSION })
  expect(box.files.has(`${REQUESTS}/r1.json`)).toBe(false)
  expect(box.storedBoard()?.goals).toEqual([SHIP])
  await box.clock.advance(6000)
  expect(coordinatorRows(box)).toEqual([])
})

test("a goal request is applied, told to Claude as the coordinator's and never as the person's, and answered with the new goals", { options: { coordinator_changes: true } }, async ($, on) => {
  const box = engine(on, TASK_LIST, JSON.stringify(board({ goals: [SHIP] })))
  await $.session.start(START)
  expect(JSON.parse(box.files.get(PRESENCE) ?? 'null')).toMatchObject({ coordinatorChanges: true })
  ask(box, 'r1', { kind: 'goal.add', text: 'Captions', top: true })
  await box.clock.advance(3000)
  const goals = [{ id: 'g2', text: 'Captions', isDone: false }, SHIP]
  expect(receiptOf(box, 'r1')).toMatchObject({ status: 'applied', goals, goalsRevision: goalsRevision(goals), changed: ['goals now: [ ] g2: Captions; [ ] g1: Ship'] })
  expect(box.storedBoard()?.goals).toEqual(goals)
  // A stale revision is refused and changes nothing.
  ask(box, 'r2', { kind: 'goal.delete', goal: 'g1', ifGoals: goalsRevision([SHIP]) })
  await box.clock.advance(3000)
  expect(receiptOf(box, 'r2')).toMatchObject({ status: 'refused' })
  expect(box.storedBoard()?.goals).toEqual(goals)
  await box.clock.advance(3000)
  expect(coordinatorRows(box)).toHaveLength(1)
  expect(coordinatorRows(box)[0]).toContain('- goals now: [ ] g2: Captions; [ ] g1: Ship')
  expect(box.rows().some(row => row.includes('Project board change by the person'))).toBe(false)
})

test('task requests go through the task tools as the pane\'s do: add with goal, status, owner and origin; edit keeps the tag; move-out; delete', { options: { coordinator_changes: true } }, async ($, on) => {
  const goals = [SHIP, { id: 'g2', text: 'Matching', isDone: false }, { id: 'g3', text: 'Captions', isDone: false }]
  const box = engine(on, [], JSON.stringify(board({ goals, order: ['2', '1'] })))
  await $.session.start(START)
  ask(box, 'r1', { kind: 'task.add', subject: 'Match DOIs', goal: 'g2', status: 'in_progress', owner: 'agent-1', from: { sessionId: '5d093c6d-0000', name: 'paper-ingestion', taskId: '80' } })
  ask(box, 'r2', { kind: 'task.edit', task: '1', subject: 'Match DOIs and ISBNs' })
  ask(box, 'r3', { kind: 'task.add', subject: 'Caption parser', goal: 'g3' })
  ask(box, 'r4', { kind: 'task.edit', task: '2', status: 'in_progress' })
  ask(box, 'r5', { kind: 'task.move-out', task: '1', to: { sessionId: 'dbc1a720-0000', name: 'paper-metadata', taskId: '9' } })
  ask(box, 'r6', { kind: 'task.delete', task: '2' })
  ask(box, 'r7', { kind: 'task.edit', task: '42', status: 'completed' })
  ask(box, 'r8', { kind: 'task.add', subject: 'x', goal: 'g9' })
  await box.clock.advance(3000)

  const created = box.taskCalls.find(c => c.tool === 'TaskCreate' && c.subject === '[g2] Match DOIs')
  expect(String(created?.description)).toContain('Moved here from session paper-ingestion (5d093c6d), task #80, by the coordinator')
  expect(box.taskCalls).toContainEqual({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress', owner: 'agent-1' })
  expect(receiptOf(box, 'r1')).toMatchObject({ status: 'applied', task: { id: '1', subject: '[g2] Match DOIs', status: 'in_progress' } })
  expect(box.taskCalls).toContainEqual({ tool: 'TaskUpdate', taskId: '1', subject: '[g2] Match DOIs and ISBNs' })
  // The start gate holds Claude's calls only: the coordinator starts a task of a later goal.
  expect(receiptOf(box, 'r4')).toMatchObject({ status: 'applied', task: { id: '2', subject: '[g3] Caption parser', status: 'in_progress' } })
  const movedOut = box.taskCalls.find(c => c.tool === 'TaskUpdate' && c.taskId === '1' && c.status === 'completed')
  expect(String(movedOut?.description)).toContain('Moved to session paper-metadata (dbc1a720) as task #9 by the coordinator')
  // The delete guard holds Claude's deletes only.
  expect(receiptOf(box, 'r6')).toMatchObject({ status: 'applied', task: { id: '2', status: 'deleted' } })
  expect(box.files.has(`${TASKS}/2.json`)).toBe(false)
  expect(receiptOf(box, 'r7')).toMatchObject({ status: 'refused', reason: 'There is no task #42 on this board.' })
  expect(receiptOf(box, 'r8')).toMatchObject({ status: 'refused', reason: 'There is no goal g9 on this board; it has g1, g2, g3.' })
  expect(box.storedBoard()?.order).toEqual(['1'])

  await box.clock.advance(3000)
  const note = coordinatorRows(box).join('\n')
  expect(note).toContain('added task #1: "[g2] Match DOIs", moved here from session paper-ingestion (task #80 there)')
  expect(note).toContain('task #1 renamed to "[g2] Match DOIs and ISBNs"')
  expect(note).toContain('moved to session paper-metadata as task #9: it is completed here; do not work on it in this session')
  expect(note).toContain('deleted task #2 ("[g3] Caption parser")')
})

test("a coordinator's message reaches Claude at once; an idle session starts a turn for it that is not the person's", { options: { coordinator_changes: true } }, async ($, on) => {
  const box = engine(on, TASK_LIST, JSON.stringify(board({})))
  await $.session.start(START)
  ask(box, 'r1', { kind: 'message', text: 'Take #80 next.' })
  await box.clock.advance(3000)
  expect(box.submits).toEqual([COORDINATOR_WAKE])
  expect(COORDINATOR_WAKE).toContain("not the person's go for a merge, deploy, spend or delete")
  expect(coordinatorRows(box).some(row => row.includes('- the coordinator says:\nTake #80 next.'))).toBe(true)
  expect(receiptOf(box, 'r1')).toMatchObject({ status: 'applied', changed: ['message delivered; the idle session started a turn for it'] })
  const messages = (box.storedBoard()?.messages ?? []) as Record<string, unknown>[]
  expect(messages.find(m => m.id === 'coordinator-r1')).toMatchObject({ dir: 'in', peer: 'Coordinator', text: 'Take #80 next.', isHandled: true })

  // A busy session gets the note and no second turn.
  await $.turn.start({ text: 'work', turnId: 't1' })
  ask(box, 'r2', { kind: 'message', text: 'Then #81.' })
  await box.clock.advance(3000)
  expect(box.submits).toHaveLength(1)
  expect(receiptOf(box, 'r2')).toMatchObject({ status: 'applied', changed: ['message delivered; Claude reads it now, or at its next turn when busy'] })
})

test('a request with a receipt already is not run again; one the board was applying when it stopped gets an unknown receipt and is not run', { options: { coordinator_changes: true } }, async ($, on) => {
  const box = engine(on, [], JSON.stringify(board({ goals: [SHIP] })))
  box.write(`${RECEIPTS}/r1.json`, JSON.stringify({ requestId: 'r1', status: 'applied' }))
  ask(box, 'r1', { kind: 'task.add', subject: 'Once', goal: 'g1' })
  box.write(`${RECEIPTS}/r2.json`, JSON.stringify({ requestId: 'r2', kind: 'task.add', status: 'applying' }))
  ask(box, 'r2', { kind: 'task.add', subject: 'Maybe', goal: 'g1' })
  await $.session.start(START)
  expect(receiptOf(box, 'r2')).toMatchObject({ status: 'unknown', kind: 'task.add' })
  await box.clock.advance(3000)
  expect(box.files.has(`${REQUESTS}/r1.json`)).toBe(false)
  expect(box.files.has(`${REQUESTS}/r2.json`)).toBe(false)
  expect(receiptOf(box, 'r1')).toEqual({ requestId: 'r1', status: 'applied' })
  expect(box.taskCalls.filter(c => c.tool === 'TaskCreate')).toEqual([])
})

test('where the engine cannot remove a file (2.1.332), each request is applied once and its file stays for the CLI to remove', { options: { coordinator_changes: true } }, async ($, on) => {
  const box = engine(on, [], JSON.stringify(board({ goals: [SHIP] })), { noRemove: true })
  await $.session.start(START)
  ask(box, 'r1', { kind: 'task.add', subject: 'Once', goal: 'g1' })
  ask(box, 'r2', { kind: 'task.add', subject: 'Twice', goal: 'g1' })
  await box.clock.advance(3000)
  expect(receiptOf(box, 'r1')).toMatchObject({ status: 'applied', task: { id: '1' } })
  expect(receiptOf(box, 'r2')).toMatchObject({ status: 'applied', task: { id: '2' } })
  expect(box.files.has(`${REQUESTS}/r1.json`)).toBe(true)
  await box.clock.advance(9000)
  expect(box.taskCalls.filter(c => c.tool === 'TaskCreate')).toHaveLength(2)
  // The board marks a request `applying` before it applies it: a stop then is not run again.
  const receiptWrites = box.writes.filter(([path]) => path === `${RECEIPTS}/r1.json`).map(([, text]) => (JSON.parse(text) as { status: string }).status)
  expect(receiptWrites).toEqual(['applying', 'applied'])
})

// The task tools: off on newer models unless CLAUDE_CODE_ENABLE_TODO_TOOLS is set.
const SETTINGS = `${CONFIG}/settings.json`
const settingsWrites = (box: Box) => box.writes.filter(([path]) => path === SETTINGS)
const taskToolsText = async (ui: { find: (q: { key: string }) => Promise<{ text?: string } | undefined> }) => (await ui.find({ key: 'task-tools' }))?.text

test('with the task tools there, the Tasks tab shows no notice', async ($, on) => {
  engine(on, TASK_LIST)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'task-tools' })).toBeUndefined()
  await ui.unmount()
})

test('without the task tools, Turn on adds the variable to settings.json, keeps the rest, and the notice goes once the tools come', async ($, on) => {
  const box = engine(on, [], undefined, { noTaskTools: true })
  box.write(SETTINGS, '{\n    "model": "opus",\n    "env": {\n        "A": "b"\n    }\n}\n')
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await taskToolsText(ui)).toContain("Claude can't make tasks in this session: the task tools are off.")
  expect(await taskToolsText(ui)).toContain(`Adds it to ${SETTINGS}`)
  await ui.press({ key: 'task-tools-on' })
  expect(box.files.get(SETTINGS)).toBe('{\n    "model": "opus",\n    "env": {\n        "A": "b",\n        "CLAUDE_CODE_ENABLE_TODO_TOOLS": "1"\n    }\n}\n')
  expect(await taskToolsText(ui)).toContain('Reading the tools again')
  // Claude Code 2.1.337 and later load them within seconds.
  box.setTaskTools(true)
  await box.clock.advance(4000)
  expect(await ui.find({ key: 'task-tools' })).toBeUndefined()
  expect(box.toasts).toContain('The task tools are on.')
  await box.clock.advance(3000)
  expect(box.rows().some(row => row.includes('the person turned on the task tools'))).toBe(true)
  await ui.unmount()
})

test('a settings.json that is missing is made with the variable alone; tools still missing after the write say restart', async ($, on) => {
  const box = engine(on, [], undefined, { noTaskTools: true })
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'task-tools-on' })
  expect(box.files.get(SETTINGS)).toBe('{\n  "env": {\n    "CLAUDE_CODE_ENABLE_TODO_TOOLS": "1"\n  }\n}\n')
  await box.clock.advance(4000)
  expect(await taskToolsText(ui)).toContain('Restart Claude Code to load the task tools.')
  expect(await ui.find({ key: 'task-tools-on' })).toBeUndefined()
  await ui.unmount()
})

test('Turn on writes nothing to a settings.json that is not a JSON object, or that has the variable already', async ($, on) => {
  const box = engine(on, [], undefined, { noTaskTools: true })
  box.write(SETTINGS, '{ "model": "opus", // a comment\n}')
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'task-tools-on' })
  expect(settingsWrites(box)).toEqual([])
  expect(await taskToolsText(ui)).toContain(`The board did not change ${SETTINGS}: it is not plain JSON.`)
  expect(await taskToolsText(ui)).toContain(TASK_TOOLS_LINE)
  await ui.unmount()
})

test('with the variable set already and the tools missing, Turn on writes nothing and says restart', async ($, on) => {
  const box = engine(on, [], undefined, { noTaskTools: true })
  box.write(SETTINGS, '{"env":{"CLAUDE_CODE_ENABLE_TODO_TOOLS":"1"}}')
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'task-tools-on' })
  await box.clock.advance(4000)
  expect(settingsWrites(box)).toEqual([])
  expect(await taskToolsText(ui)).toContain('Restart Claude Code')
  await ui.unmount()
})

test('without the task tools, a task added in the pane or by the coordinator is refused with the reason, and no call is made', { options: { coordinator_changes: true } }, async ($, on) => {
  const box = engine(on, [], JSON.stringify(board({ goals: [SHIP] })), { noTaskTools: true })
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'add-task-0', text: 'Write the README' })
  expect((await ui.find({ type: 'Text', text: /The task tools are off/ }))?.text).toBe(`✕ ${TASK_TOOLS_OFF}`)
  ask(box, 'r1', { kind: 'task.add', subject: 'Once', goal: 'g1' })
  await box.clock.advance(3000)
  expect(receiptOf(box, 'r1')).toMatchObject({ status: 'refused', reason: TASK_TOOLS_OFF })
  // A bug made into a task, too.
  const tool = $.tool.run as unknown as (input: Record<string, unknown>) => Promise<unknown>
  await tool({ tool: 'mcp__project-board__note_finding', tool_use_id: 'n1', title: 'Leak in the poll' })
  await ui.press({ key: 'tab-bugs' })
  await ui.press({ key: 'finding-f1' })
  await ui.press({ key: 'finding-task' })
  expect(box.storedBoard()?.findings).toMatchObject([{ id: 'f1', status: 'open' }])
  expect(box.taskCalls.filter(c => c.tool === 'TaskCreate')).toEqual([])
  await ui.unmount()
})

test('tools the person turned on by hand are seen at the next turn', async ($, on) => {
  const box = engine(on, [], undefined, { noTaskTools: true })
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'task-tools' })).toBeDefined()
  box.setTaskTools(true)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  expect(await ui.find({ key: 'task-tools' })).toBeUndefined()
  await ui.unmount()
})

test('a tool list that cannot be read shows no notice and lets a task add go to the engine', async ($, on) => {
  const box = engine(on, [], undefined, { toolListFails: true })
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'task-tools' })).toBeUndefined()
  await ui.input({ key: 'add-task-0', text: 'Write the README' })
  expect(box.taskCalls.filter(c => c.tool === 'TaskCreate')).toHaveLength(1)
  await ui.unmount()
})

test('a settings write that does not land is told, and the tools are not read as on', async ($, on) => {
  const box = engine(on, [], undefined, { noTaskTools: true, dropWritesTo: SETTINGS })
  box.write(SETTINGS, '{}')
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'task-tools-on' })
  expect(await taskToolsText(ui)).toContain(`The board did not change ${SETTINGS}: the file changed while the board wrote it.`)
  await box.clock.advance(4000)
  expect(await ui.find({ key: 'task-tools-on' })).toBeUndefined()
  await ui.unmount()
})
