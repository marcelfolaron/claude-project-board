// Pure rules of the Subagents tab: the agents the conversation's Agent calls
// spawned, what the engine's live list says of them, and the call that holds
// an agent's goal and report.
import type { AgentDetail, AgentEntry } from '../types'
import type { RowLike } from './messages'

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

// The statuses of an agent that may still do work.
const LIVE = new Set(['pending', 'running', 'waiting', 'idle', 'paused'])
export const isLive = (status: string): boolean => LIVE.has(status)

// The statuses of an agent at work now: starting, in a turn, or held on its own
// background work or a plan's approval. One parked between turns (`idle`, until
// a message wakes it) or ended is not.
const WORKING = new Set(['pending', 'running', 'waiting'])
export const isWorking = (status: string): boolean => WORKING.has(status)

// What Claude is told when the session's process started again (a quota switch
// or a restart) and subagents it had at work ended with the process before.
export function lostAgentsText(agents: readonly AgentEntry[]): string {
  const one = agents.length === 1
  return [
    `This session's process started again (a quota switch or a restart), and that ended the subagents it ran. ${one ? 'This subagent was' : 'These subagents were'} at work and ${one ? 'is' : 'are'} gone, so ${one ? 'its' : 'their'} work may be unfinished. Do not wait for ${one ? 'its report' : 'their reports'}: check what each got done (its files, its PR, its task) and start it again where it is not done.`,
    ...agents.map(a => `- ${a.description !== '' ? JSON.stringify(a.description) : a.id} (${[a.type, `agent ${a.id}`].filter(x => x !== '').join(', ')})`),
  ].join('\n')
}

export const newAgent = (id: string, at: string): AgentEntry => ({
  id,
  parentId: '',
  description: '',
  type: '',
  model: '',
  effort: '',
  isolation: '',
  isBackground: false,
  name: '',
  status: '',
  startedAt: '',
  tokens: 0,
  cwd: '',
  seenAt: at,
  isRead: false,
})

// The agents the Agent calls in these rows spawned. An answered call that did
// not run in the background is done; one whose tool failed, failed.
export function agentsFromRows(rows: readonly RowLike[], parentId: string, at: string): AgentEntry[] {
  const found: AgentEntry[] = []
  for (const row of rows) {
    if (row.role !== 'assistant') continue
    for (const use of row.toolUses) {
      if (use.tool !== 'Agent' || use.agentId === undefined || use.agentId === '') continue
      const input = use.input
      const isBackground = input.run_in_background === true
      let status = ''
      if (use.isError === true) status = 'failed'
      else if (use.text !== undefined && !isBackground) status = 'completed'
      found.push({
        ...newAgent(use.agentId, at),
        parentId,
        description: str(input.description),
        type: str(input.subagent_type) || 'general-purpose',
        model: str(input.model),
        effort: str(input.effort),
        isolation: str(input.isolation),
        isBackground,
        name: str(input.name),
        status,
      })
    }
  }
  return found
}

// What `$.agent.list()` gives for one agent, as far as the board reads it.
export type LiveAgent = {
  id: string
  description?: string
  type?: string
  status?: string
  parentId?: string
  name?: string
  model?: string
  effort?: unknown
  tokenCount?: number
  startTime?: number
  cwd?: string
}

export function fromLive(info: LiveAgent, at: string): AgentEntry {
  return {
    ...newAgent(info.id, at),
    parentId: str(info.parentId),
    description: str(info.description),
    type: str(info.type),
    model: str(info.model),
    effort: info.effort === undefined ? '' : String(info.effort),
    name: str(info.name),
    status: str(info.status),
    startedAt: typeof info.startTime === 'number' ? new Date(info.startTime).toISOString() : '',
    tokens: typeof info.tokenCount === 'number' ? info.tokenCount : 0,
    cwd: str(info.cwd),
  }
}

// One record of an agent from two: what the newer one knows wins, what it
// leaves empty is kept; the board's own bookkeeping (seenAt, isRead) stays.
export function mergeAgent(held: AgentEntry, newer: AgentEntry): AgentEntry {
  const pick = <K extends keyof AgentEntry>(key: K): AgentEntry[K] => {
    const value = newer[key]
    return value === '' || value === 0 || value === false ? held[key] : value
  }
  return {
    id: held.id,
    parentId: pick('parentId'),
    description: pick('description'),
    type: pick('type'),
    model: pick('model'),
    effort: pick('effort'),
    isolation: pick('isolation'),
    isBackground: held.isBackground || newer.isBackground,
    name: pick('name'),
    status: pick('status'),
    startedAt: pick('startedAt'),
    tokens: pick('tokens'),
    cwd: pick('cwd'),
    seenAt: held.seenAt,
    isRead: held.isRead,
  }
}

export function mergeAgents(held: readonly AgentEntry[], found: readonly AgentEntry[]): AgentEntry[] {
  const next = [...held]
  for (const agent of found) {
    const at = next.findIndex(a => a.id === agent.id)
    if (at === -1) next.push(agent)
    else next[at] = mergeAgent(next[at] as AgentEntry, agent)
  }
  return next
}

// The goal and report of an agent: the prompt of the Agent call that spawned
// it, and what the call answered.
export function agentCall(rows: readonly RowLike[], id: string): AgentDetail {
  for (const row of rows) {
    if (row.role !== 'assistant') continue
    for (const use of row.toolUses) {
      if (use.tool === 'Agent' && use.agentId === id) return { id, prompt: str(use.input.prompt), report: use.text ?? '', isFound: true }
    }
  }
  return { id, prompt: '', report: '', isFound: false }
}

// `12345` tokens as `12.3k`.
export const tokensText = (tokens: number): string => (tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens))
