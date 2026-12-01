// The Decisions tab: the session's decision log (by design one per session; the log is
// the record). Questions waiting for the person, decisions Claude recorded for
// them to confirm, and the decided ones, a page at a time. Element table, data
// and callbacks only; the hooks in register.tsx do the work.
import type { ElementTable } from 'claude-code'

import type { Decision } from '../types'
import { isStanding, pageOf, toConfirm } from './decisions'
import { when } from './pane-messages'
import type { PaneActions, PaneModel } from './pane'

// The rows the pane draws above and around the decided list: the header (its
// rule, the gap, the name, the bar and the gap under them: 5), the tabs and
// their rule (3), the gap under them (1), the Add field and its gap (2), the
// decided heading (1), the pager (1) and the withdrawn fold (1).
const CHROME_ROWS = 14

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

const BY: Record<Decision['by'], string> = {
  question: 'you answered a question',
  claude: 'recorded by Claude',
  person: 'you wrote it',
}

function decisionRow(E: ElementTable, act: PaneActions, d: Decision, mark: string, color?: 'claude' | 'warning' | 'success') {
  const { Button, Text } = E
  const what = d.status === 'decided' ? (d.question !== '' ? `${d.question} → ${d.answer}` : d.answer) : d.question
  return (
    <Button key={`decision-${d.id}`} plain onPress={() => act.openDecision(d.id)}>
      <Text color={color} dimColor={color === undefined}>
        {mark}
      </Text>
      <Text dimColor>{` ${d.id} `}</Text>
      <Text wrap="truncate-end" dimColor={d.status === 'withdrawn'} strikethrough={d.status === 'withdrawn'}>
        {what}
      </Text>
    </Button>
  )
}

export function decisionsView(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button, Input } = E
  const log = m.board.decisions
  const asked = log.filter(d => d.status === 'open')
  const unconfirmed = log.filter(toConfirm)
  const decided = log.filter(isStanding).reverse()
  const withdrawn = log.filter(d => d.status === 'withdrawn')
  // A page is what fits the pane's rows once the other lists are drawn.
  const listed = (n: number) => (n === 0 ? 0 : n + 2)
  const size = m.rows - CHROME_ROWS - listed(asked.length) - listed(unconfirmed.length)
  const page = pageOf(decided, m.view.decisionPage, size)

  return (
    <Box flexDirection="column">
      <Box marginBottom={1}>
        <Input
          key={`add-decision-${log.length}`}
          label="Add"
          placeholder="what you decided, Enter logs it"
          submitLabel="log"
          value={m.draft('add-decision', '')}
          onInput={text => act.draft('add-decision', text)}
          onSubmit={text => act.addDecision(text)}
        />
      </Box>
      {asked.length === 0 ? null : (
        <Box flexDirection="column" marginBottom={1}>
          {heading(E, 'Waiting for you', String(asked.length))}
          {asked.map(d => decisionRow(E, act, d, '?', 'warning'))}
        </Box>
      )}
      {unconfirmed.length === 0 ? null : (
        <Box flexDirection="column" marginBottom={1}>
          {heading(E, 'Recorded by Claude, to confirm', String(unconfirmed.length))}
          {unconfirmed.map(d => decisionRow(E, act, d, '◇', 'warning'))}
        </Box>
      )}
      <Box flexDirection="column">
        {heading(E, 'Decided', decided.length > 0 ? String(decided.length) : '')}
        {decided.length === 0 ? <Text dimColor>Nothing decided yet. Answers to Claude's questions are logged here by themselves.</Text> : null}
        {page.items.map(d => decisionRow(E, act, d, '✓', 'success'))}
        {page.pages > 1 ? (
          <Box flexDirection="row" columnGap={3}>
            <Button key="decisions-newer" label="‹ Newer" plain dimColor={page.page === 0} onPress={() => act.decisionPage(page.page - 1)} />
            <Text dimColor>{`${page.page + 1} of ${page.pages}`}</Text>
            <Button key="decisions-older" label="Older ›" plain dimColor={page.page === page.pages - 1} onPress={() => act.decisionPage(page.page + 1)} />
          </Box>
        ) : null}
      </Box>
      {withdrawn.length === 0 ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Button key="toggle-withdrawn" label="Withdrawn" plain onPress={() => act.toggleHandled()}>
            <Text dimColor>{`${m.view.showHandled ? '▾' : '▸'} Withdrawn  ${withdrawn.length}`}</Text>
          </Button>
          {m.view.showHandled ? withdrawn.map(d => decisionRow(E, act, d, '✕')) : null}
        </Box>
      )}
    </Box>
  )
}

export function decisionDetail(E: ElementTable, m: PaneModel, act: PaneActions, d: Decision) {
  const { Box, Text, Button, Input } = E
  const isOpen = d.status === 'open'
  const wordsKey = `decision-words-${d.id}`

  return (
    <Box flexDirection="column">
      <Button key="decision-back" label="← Decisions" plain dimColor onPress={() => act.closeDecision()} />
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        <Text bold>{d.question !== '' ? d.question : d.answer}</Text>
        <Text dimColor>{`${d.id} · ${BY[d.by]} · ${when(d.at)} UTC${toConfirm(d) ? ' · not confirmed' : ''}`}</Text>
      </Box>
      {d.status !== 'open' && d.question !== '' ? <Text>{`Answer: ${d.answer}`}</Text> : null}
      {d.words !== '' ? <Text dimColor>{`Your words: ${d.words}`}</Text> : null}
      {d.options.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          <Text dimColor>{isOpen ? 'Pick one:' : 'The options were:'}</Text>
          {d.options.map((o, n) => {
            const marks = [o.label === d.recommendation ? 'recommended' : '', o.label === d.answer ? 'chosen' : ''].filter(x => x !== '').join(', ')
            const line = `${o.label}${marks !== '' ? ` (${marks})` : ''}${o.effect !== '' ? ` — ${o.effect}` : ''}`
            return isOpen ? (
              <Button key={`decision-pick-${n}`} plain onPress={() => act.decide(d.id, o.label)}>
                <Text color="claude">{`${n + 1}. `}</Text>
                <Text>{line}</Text>
              </Button>
            ) : (
              <Text key={`decision-option-${n}`} dimColor={o.label !== d.answer}>{`· ${line}`}</Text>
            )
          })}
        </Box>
      ) : null}
      {isOpen ? (
        <Box flexDirection="column" marginTop={1}>
          <Input
            key={wordsKey}
            label="Your words"
            placeholder="optional, sent with the pick; or type another answer and press Enter"
            submitLabel="decide"
            value={m.draft(wordsKey, '')}
            onInput={text => act.draft(wordsKey, text)}
            onSubmit={text => act.decideOther(d.id, text)}
          />
        </Box>
      ) : null}
      <Box flexDirection="row" flexWrap="wrap" columnGap={3} marginTop={1}>
        {toConfirm(d) ? (
          <Button key="decision-confirm" label="Confirm" plain onPress={() => act.confirmDecision(d.id)}>
            <Text color="success">✓ Confirm</Text>
          </Button>
        ) : null}
        {d.status === 'decided' ? <Button key="decision-reopen" label="↺ Decide again" plain onPress={() => act.reopenDecision(d.id)} /> : null}
        {d.status !== 'withdrawn' ? (
          <Button key="decision-withdraw" label="Withdraw" plain onPress={() => act.withdrawDecision(d.id)}>
            <Text color="error">✕ Withdraw</Text>
          </Button>
        ) : (
          <Button key="decision-restore" label="↺ Restore" plain onPress={() => act.reopenDecision(d.id)} />
        )}
      </Box>
    </Box>
  )
}
