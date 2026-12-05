// The PRs and Bugs tabs: the pull requests this session opened or the person
// added, and the findings noted for later. Element table, data and callbacks
// only; the hooks in register.tsx do the work.
import type { Color, ElementTable } from 'claude-code'

import type { Finding, PrEntry, Severity } from '../types'
import { byUrgency, SEVERITY_OPTIONS } from './findings'
import { when } from './pane-messages'
import type { PaneActions, PaneModel } from './pane'
import { isOpenPr } from './prs'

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

function prMark(pr: PrEntry): { glyph: string; color?: Color } {
  if (pr.state === 'MERGED') return { glyph: '✓', color: 'merged' }
  if (pr.state === 'CLOSED') return { glyph: '✕' }
  if (pr.isDraft) return { glyph: '◌' }
  if (pr.state === 'OPEN') return { glyph: '●', color: 'success' }
  return { glyph: '○' }
}

// `✓3 ✕1 …2`: passed, failed and pending checks, the empty ones left out.
export function checksText(pr: PrEntry): string {
  const parts = [pr.checks.pass > 0 ? `✓${pr.checks.pass}` : '', pr.checks.fail > 0 ? `✕${pr.checks.fail}` : '', pr.checks.pending > 0 ? `…${pr.checks.pending}` : '']
  return parts.filter(p => p !== '').join(' ')
}

const prKey = (pr: PrEntry): string => `pr-${pr.repo}-${pr.number}`

function prRow(E: ElementTable, act: PaneActions, pr: PrEntry, by: string) {
  const { Button, Text } = E
  const mark = prMark(pr)
  const status = [checksText(pr), pr.reviewDecision.toLowerCase().replace(/_/g, ' '), pr.verdict, by !== '' ? `by ${by}` : '', pr.error !== '' ? '⚠ last read failed' : '']
    .filter(x => x !== '')
    .join(' · ')
  return (
    <Button key={prKey(pr)} plain onPress={() => act.openPr(pr.url)}>
      <Text color={mark.color} dimColor={mark.color === undefined}>
        {mark.glyph}
      </Text>
      <Text dimColor>{` #${pr.number} `}</Text>
      <Text wrap="truncate-end">{pr.title !== '' ? pr.title : pr.url}</Text>
      <Text dimColor>{status !== '' ? `  ${status}` : ''}</Text>
    </Button>
  )
}

export function prsView(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button, Input } = E
  const open = m.board.prs.filter(isOpenPr)
  const closed = m.board.prs.filter(pr => !isOpenPr(pr))
  // The subagent that opened a PR, by its description.
  const by = (pr: PrEntry) => (pr.agentId === '' ? '' : (m.board.agents.find(a => a.id === pr.agentId)?.description ?? 'a subagent'))

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Input
          key={`add-pr-${m.board.prs.length}`}
          label="Add"
          placeholder="a PR URL, owner/repo#12 or a number, Enter adds it"
          submitLabel="add"
          value={m.draft('add-pr', '')}
          onInput={text => act.draft('add-pr', text)}
          onSubmit={text => act.addPr(text)}
        />
      </Box>
      <Box flexDirection="column" marginBottom={1}>
        {heading(E, 'Open', open.length > 0 ? String(open.length) : '')}
        {open.length === 0 ? <Text dimColor>No open PR. A `gh pr create` in this session adds its PR here.</Text> : null}
        {open.map(pr => prRow(E, act, pr, by(pr)))}
      </Box>
      {closed.length === 0 ? null : (
        <Box flexDirection="column" marginBottom={1}>
          <Button key="toggle-closed-prs" label="Merged and closed" plain onPress={() => act.toggleHandled()}>
            <Text dimColor>{`${m.view.showHandled ? '▾' : '▸'} Merged and closed  ${closed.length}`}</Text>
          </Button>
          {m.view.showHandled ? closed.map(pr => prRow(E, act, pr, by(pr))) : null}
        </Box>
      )}
      <Button key="refresh-prs" label="↻ Refresh" plain onPress={() => act.refreshPrs()} />
    </Box>
  )
}

export function prDetail(E: ElementTable, act: PaneActions, pr: PrEntry) {
  const { Box, Text, Button, Link } = E
  const mark = prMark(pr)
  const state = pr.state === '' ? 'not read yet' : `${pr.isDraft ? 'draft, ' : ''}${pr.state.toLowerCase()}`
  return (
    <Box flexDirection="column">
      <Button key="pr-back" label="← PRs" plain dimColor onPress={() => act.closePr()} />
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        <Text bold>
          <Text color={mark.color}>{`${mark.glyph} `}</Text>
          {pr.title !== '' ? pr.title : `#${pr.number}`}
        </Text>
        <Link href={pr.url} label={`${pr.repo}#${pr.number}`} />
      </Box>
      <Text>{`State: ${state}`}</Text>
      <Text>{`Checks: ${checksText(pr) || 'none reported'}`}</Text>
      <Text>{`Review: ${pr.reviewDecision !== '' ? pr.reviewDecision.toLowerCase().replace(/_/g, ' ') : 'no decision'}`}</Text>
      <Text>{`Codex: ${pr.verdict !== '' ? pr.verdict : 'no verdict yet'}`}</Text>
      <Text dimColor>{pr.checkedAt !== '' ? `read ${when(pr.checkedAt)} UTC` : 'not read yet'}</Text>
      {pr.error !== '' ? <Text color="warning">{`⚠ ${pr.error}`}</Text> : null}
      <Box flexDirection="row" flexWrap="wrap" columnGap={3} marginTop={1}>
        <Button key="pr-refresh" label="↻ Refresh" plain onPress={() => act.refreshPr(pr.url)} />
        <Button key="pr-remove" label="Stop tracking" plain onPress={() => act.removePr(pr.url)}>
          <Text color="error">✕ Stop tracking</Text>
        </Button>
      </Box>
    </Box>
  )
}

const SEVERITY_MARK: Record<Severity, { glyph: string; color?: Color }> = {
  high: { glyph: '▲', color: 'error' },
  medium: { glyph: '◆', color: 'warning' },
  low: { glyph: '▽' },
}

function findingRow(E: ElementTable, act: PaneActions, f: Finding) {
  const { Button, Text } = E
  const mark = SEVERITY_MARK[f.severity]
  const isOpen = f.status === 'open'
  return (
    <Button key={`finding-${f.id}`} plain onPress={() => act.openFinding(f.id)}>
      <Text color={isOpen ? mark.color : undefined} dimColor={!isOpen || mark.color === undefined}>
        {mark.glyph}
      </Text>
      <Text dimColor>{` ${f.id} `}</Text>
      <Text wrap="truncate-end" dimColor={!isOpen} strikethrough={f.status === 'dismissed'}>
        {f.title}
      </Text>
      <Text dimColor>{f.status === 'tasked' && f.taskId !== null ? `  → #${f.taskId}` : f.status === 'fixed' ? '  ✓ fixed' : ''}</Text>
    </Button>
  )
}

export function bugsView(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button, Input } = E
  const open = byUrgency(m.board.findings.filter(f => f.status === 'open'))
  const closed = m.board.findings.filter(f => f.status !== 'open')

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Input
          key={`add-finding-${m.board.findings.length}`}
          label="Add"
          placeholder="a bug or problem for later, Enter adds it"
          submitLabel="add"
          value={m.draft('add-finding', '')}
          onInput={text => act.draft('add-finding', text)}
          onSubmit={text => act.addFinding(text)}
        />
      </Box>
      <Box flexDirection="column" marginBottom={1}>
        {heading(E, 'Open', open.length > 0 ? String(open.length) : '')}
        {open.length === 0 ? <Text dimColor>Nothing noted. Claude notes findings with its note_finding tool.</Text> : null}
        {open.map(f => findingRow(E, act, f))}
      </Box>
      {closed.length === 0 ? null : (
        <Box flexDirection="column">
          <Button key="toggle-closed-findings" label="Tasked and closed" plain onPress={() => act.toggleHandled()}>
            <Text dimColor>{`${m.view.showHandled ? '▾' : '▸'} Tasked and closed  ${closed.length}`}</Text>
          </Button>
          {m.view.showHandled ? closed.map(f => findingRow(E, act, f)) : null}
        </Box>
      )}
    </Box>
  )
}

// What closed a finding, for its detail line: fixed or not a bug, by whom, when.
function closedText(f: Finding): string {
  if (f.status !== 'fixed' && f.status !== 'dismissed') return ''
  const what = f.status === 'fixed' ? 'fixed' : f.closedBy === 'claude' ? 'not a bug' : 'dismissed'
  const who = f.closedBy === 'claude' ? ' by Claude' : f.closedBy === 'task' ? ' with its task' : f.closedBy === 'person' ? ' by you' : ''
  return ` · ${what}${who}${f.closedAt !== '' ? ` ${when(f.closedAt)} UTC` : ''}`
}

export function findingEditor(E: ElementTable, m: PaneModel, act: PaneActions, f: Finding) {
  const { Box, Text, Button, Input, Select } = E
  const field = (name: 'title' | 'detail' | 'location', label: string, rows?: number) => (
    <Input
      key={`finding-${name}-${f.id}`}
      label={label}
      {...(rows !== undefined ? { rows } : {})}
      submitLabel="save"
      value={m.draft(`finding-${name}-${f.id}`, f[name])}
      onInput={text => act.draft(`finding-${name}-${f.id}`, text)}
      onSubmit={text => act.setFinding(f.id, name, text)}
    />
  )
  const origin = f.by === 'claude' ? 'noted by Claude' : 'noted by you'
  const status = f.status === 'tasked' && f.taskId !== null ? ` · task #${f.taskId}` : closedText(f)

  return (
    <Box flexDirection="column">
      <Button key="finding-back" label="← Bugs" plain dimColor onPress={() => act.closeFinding()} />
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        <Text dimColor>{`${f.id} · ${origin} ${when(f.at)} UTC${status}`}</Text>
        {f.closeNote !== '' ? <Text wrap="wrap">{f.closeNote}</Text> : null}
      </Box>
      {field('title', 'Title')}
      <Select key={`finding-severity-${f.id}`} label="Severity" options={SEVERITY_OPTIONS} value={f.severity} onSelect={value => act.setFinding(f.id, 'severity', value)} />
      {field('detail', 'Detail', 4)}
      {field('location', 'Where')}
      <Box flexDirection="row" flexWrap="wrap" columnGap={3} marginTop={1}>
        {f.status === 'open' ? (
          <Button key="finding-task" label="Make it a task" plain onPress={() => act.findingToTask(f.id)}>
            <Text color="success">→ Make it a task</Text>
          </Button>
        ) : null}
        <Button key="finding-dismiss" label={f.status === 'open' ? 'Dismiss' : 'Reopen'} plain onPress={() => act.toggleFinding(f.id)}>
          <Text color={f.status === 'open' ? 'error' : undefined}>{f.status === 'open' ? '✕ Dismiss' : '↺ Reopen'}</Text>
        </Button>
      </Box>
    </Box>
  )
}
