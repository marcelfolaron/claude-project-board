// The Subagents tab: the agents this session spawned, running ones first, with
// their type, model, effort, status, tokens and the PRs they opened; the detail
// shows an agent's goal (its prompt) and its report. Element table, data and
// callbacks only; the hooks in register.tsx do the work.
import type { Color, ElementTable } from 'claude-code'

import type { AgentEntry } from '../types'
import { isLive, tokensText } from './agents'
import { pageOf } from './decisions'
import { when } from './pane-messages'
import type { PaneActions, PaneModel } from './pane'

// The rows the pane draws around the finished list: the header (5), the tabs and
// their rule (3), the gap under them (1), the running heading and its gap (2),
// the finished fold (1), the pager (1) and the Refresh button with its gap (2).
const CHROME_ROWS = 15

const MARK: Record<string, { glyph: string; color?: Color }> = {
  pending: { glyph: '◌' },
  running: { glyph: '●', color: 'claude' },
  waiting: { glyph: '◐', color: 'warning' },
  idle: { glyph: '◌' },
  paused: { glyph: '‖', color: 'warning' },
  completed: { glyph: '✓', color: 'success' },
  failed: { glyph: '✕', color: 'error' },
  killed: { glyph: '✕' },
  ended: { glyph: '✓' },
}

const markOf = (status: string): { glyph: string; color?: Color } => MARK[status] ?? { glyph: '○' }

function heading(E: ElementTable, title: string, count: string) {
  const { Text } = E
  return (
    <Text>
      <Text bold color="claude">
        {title}
      </Text>
      <Text dimColor>{count === '' ? '' : `  ${count}`}</Text>
    </Text>
  )
}

const facts = (a: AgentEntry, prs: number): string =>
  [a.type, a.model, a.tokens > 0 ? `${tokensText(a.tokens)} tokens` : '', prs > 0 ? `${prs} PR${prs === 1 ? '' : 's'}` : ''].filter(x => x !== '').join(' · ')

function agentRow(E: ElementTable, act: PaneActions, a: AgentEntry, prs: number) {
  const { Button, Text } = E
  const mark = markOf(a.status)
  return (
    <Button key={`agent-${a.id}`} plain onPress={() => act.openAgent(a.id)}>
      <Text color={mark.color} dimColor={mark.color === undefined}>
        {mark.glyph}
      </Text>
      {' '}
      <Text wrap="truncate-end">{a.description !== '' ? a.description : a.id}</Text>
      <Text dimColor>{`  ${facts(a, prs)}`}</Text>
    </Button>
  )
}

export function agentsView(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button } = E
  const prsBy = (id: string) => m.board.prs.filter(pr => pr.agentId === id).length
  const running = m.board.agents.filter(a => isLive(a.status))
  const finished = m.board.agents.filter(a => !isLive(a.status)).reverse()
  const page = pageOf(finished, m.view.agentPage, m.rows - CHROME_ROWS - running.length)

  return (
    <Box flexDirection="column">
      <Box flexDirection="column" marginBottom={1}>
        {heading(E, 'Running', running.length > 0 ? String(running.length) : '')}
        {running.length === 0 ? <Text dimColor>No subagent runs now.</Text> : null}
        {running.map(a => agentRow(E, act, a, prsBy(a.id)))}
      </Box>
      {finished.length === 0 ? null : (
        <Box flexDirection="column" marginBottom={1}>
          <Button key="toggle-finished-agents" label="Finished" plain onPress={() => act.toggleHandled()}>
            <Text dimColor>{`${m.view.showHandled ? '▾' : '▸'} Finished  ${finished.length}`}</Text>
          </Button>
          {m.view.showHandled ? page.items.map(a => agentRow(E, act, a, prsBy(a.id))) : null}
          {m.view.showHandled && page.pages > 1 ? (
            <Box flexDirection="row" columnGap={3}>
              <Button key="agents-newer" label="‹ Newer" plain dimColor={page.page === 0} onPress={() => act.agentPage(page.page - 1)} />
              <Text dimColor>{`${page.page + 1} of ${page.pages}`}</Text>
              <Button key="agents-older" label="Older ›" plain dimColor={page.page === page.pages - 1} onPress={() => act.agentPage(page.page + 1)} />
            </Box>
          ) : null}
        </Box>
      )}
      <Button key="refresh-agents" label="↻ Refresh" plain onPress={() => act.refreshAgents()} />
    </Box>
  )
}

export function agentDetail(E: ElementTable, m: PaneModel, act: PaneActions, a: AgentEntry) {
  const { Box, Text, Button, Input, Markdown } = E
  const mark = markOf(a.status)
  const detail = m.agentDetail !== null && m.agentDetail.id === a.id ? m.agentDetail : null
  const prs = m.board.prs.filter(pr => pr.agentId === a.id)
  const where = [a.isolation !== '' ? a.isolation : '', a.isBackground ? 'in the background' : '', a.cwd].filter(x => x !== '').join(' · ')

  return (
    <Box flexDirection="column">
      <Button key="agent-back" label="← Subagents" plain dimColor onPress={() => act.closeAgent()} />
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        <Text bold>
          <Text color={mark.color}>{`${mark.glyph} `}</Text>
          {a.description !== '' ? a.description : a.id}
        </Text>
        <Text dimColor>{[a.status !== '' ? a.status : 'status unknown', a.type, a.model, a.effort !== '' ? `effort ${a.effort}` : ''].filter(x => x !== '').join(' · ')}</Text>
        <Text dimColor>
          {[a.startedAt !== '' ? `started ${when(a.startedAt)} UTC` : `seen ${when(a.seenAt)} UTC`, a.tokens > 0 ? `${tokensText(a.tokens)} tokens` : '', a.name !== '' ? `name ${a.name}` : ''].filter(x => x !== '').join(' · ')}
        </Text>
        {where !== '' ? (
          <Text dimColor wrap="truncate-start">
            {where}
          </Text>
        ) : null}
      </Box>
      {prs.length > 0 ? (
        <Box flexDirection="column" marginBottom={1}>
          {heading(E, 'PRs it opened', String(prs.length))}
          {prs.map(pr => (
            <Text key={`agent-pr-${pr.url}`}>{`#${pr.number} ${pr.title !== '' ? pr.title : pr.url}`}</Text>
          ))}
        </Box>
      ) : null}
      {detail === null ? <Text dimColor>Reading its goal and report…</Text> : null}
      {detail !== null && !detail.isFound ? <Text dimColor>Its Agent call is no longer in the conversation (a compaction took it), so its goal and report are not shown.</Text> : null}
      {detail !== null && detail.isFound ? (
        <Box flexDirection="column">
          {heading(E, 'Goal', '')}
          <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={1} marginBottom={1}>
            <Markdown text={detail.prompt !== '' ? detail.prompt : '(no prompt)'} />
          </Box>
          {heading(E, 'Report', '')}
          <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
            {detail.report !== '' ? <Markdown text={detail.report} /> : <Text dimColor>No report yet.</Text>}
          </Box>
        </Box>
      ) : null}
      {isLive(a.status) ? (
        <Box marginTop={1}>
          <Input
            key={`agent-message-${a.id}`}
            label="Message"
            placeholder="words for this subagent, Enter sends them"
            submitLabel="send"
            value={m.draft(`agent-message-${a.id}`, '')}
            onInput={text => act.draft(`agent-message-${a.id}`, text)}
            onSubmit={text => act.messageAgent(a.id, text)}
          />
        </Box>
      ) : null}
    </Box>
  )
}
