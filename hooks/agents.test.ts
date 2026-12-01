import { expect, test } from 'claude-code/testing'

import { agentCall, agentsFromRows, fromLive, mergeAgent, newAgent, tokensText } from './agents'

const call = (agentId: string, input: Record<string, unknown>, text?: string, isError?: true) => ({
  tool_use_id: `t-${agentId}`,
  tool: 'Agent',
  input,
  agentId,
  ...(text !== undefined ? { text } : {}),
  ...(isError ? { isError } : {}),
})

test('an Agent call names the agent it spawned, its type, model and whether it is done', async () => {
  const rows = [
    {
      role: 'assistant' as const,
      text: '',
      toolUses: [
        call('a1', { description: 'Fix the pull', prompt: 'Do it', subagent_type: 'general-purpose', model: 'opus', effort: 'high', isolation: 'worktree' }, 'Done: PR #12'),
        call('a2', { description: 'Watch CI', prompt: 'Watch', run_in_background: true }, 'Launched'),
        call('a3', { description: 'Broken', prompt: 'x' }, 'boom', true),
      ],
    },
  ]
  const agents = agentsFromRows(rows, '', 'now')
  expect(agents.map(a => [a.id, a.status, a.isBackground])).toEqual([
    ['a1', 'completed', false],
    ['a2', '', true],
    ['a3', 'failed', false],
  ])
  expect(agents[0]).toMatchObject({ description: 'Fix the pull', type: 'general-purpose', model: 'opus', effort: 'high', isolation: 'worktree', parentId: '' })
  expect(agentCall(rows, 'a1')).toEqual({ id: 'a1', prompt: 'Do it', report: 'Done: PR #12', isFound: true })
  expect(agentCall(rows, 'zz').isFound).toBe(false)
})

test("the engine's live record fills in what the call left out; the board's own bookkeeping stays", async () => {
  const held = { ...newAgent('a1', 'then'), description: 'Fix the pull', model: 'opus', isRead: true }
  const live = fromLive({ id: 'a1', status: 'running', model: 'claude-opus-5-5', tokenCount: 12345, startTime: Date.UTC(2026, 11, 1, 10, 0), cwd: '/wt' }, 'now')
  expect(mergeAgent(held, live)).toMatchObject({
    description: 'Fix the pull',
    model: 'claude-opus-5-5',
    status: 'running',
    tokens: 12345,
    startedAt: '2026-12-01T10:00:00.000Z',
    cwd: '/wt',
    seenAt: 'then',
    isRead: true,
  })
  expect(tokensText(12345)).toBe('12.3k')
  expect(tokensText(800)).toBe('800')
})
