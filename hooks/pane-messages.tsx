// The Messages tab: whom this session waits on, what other sessions sent it,
// what it sent, and the sessions ListAgents lists. Element table, data and
// callbacks only; the hooks in register.tsx do the work.
import type { ElementTable } from 'claude-code'

import type { MessageEntry } from '../types'
import { firstLine } from './board'
import { MESSAGE_TEXT_KEPT, waitingOn } from './messages'
import type { PaneActions, PaneModel } from './pane'

// `2026-12-01T01:14:00.000Z` as `12-01 01:14`, in UTC as stored.
export const when = (iso: string): string => (iso.length >= 16 ? iso.slice(5, 16).replace('T', ' ') : iso)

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

function messageRow(E: ElementTable, act: PaneActions, entry: MessageEntry, key: string, mark: string, markColor?: 'claude' | 'warning') {
  const { Button, Text } = E
  return (
    <Button key={key} plain onPress={() => act.openMessage(entry.id)}>
      <Text color={markColor} dimColor={markColor === undefined}>
        {mark}
      </Text>
      {' '}
      <Text bold={!entry.isHandled}>{entry.peer}</Text>
      <Text dimColor>{` ${when(entry.at)} `}</Text>
      <Text wrap="truncate-end" dimColor={entry.isHandled}>
        {firstLine(entry.text)}
      </Text>
    </Button>
  )
}

export function messagesView(E: ElementTable, m: PaneModel, act: PaneActions) {
  const { Box, Text, Button } = E
  const messages = m.board.messages
  const waiting = waitingOn(messages).slice().reverse()
  const inbox = messages.filter(x => x.dir === 'in').reverse()
  const unread = inbox.filter(x => !x.isHandled)
  const handled = inbox.filter(x => x.isHandled)
  const sent = messages.filter(x => x.dir === 'out').reverse()

  return (
    <Box flexDirection="column">
      <Box flexDirection="column" marginBottom={1}>
        {heading(E, 'Waiting on', waiting.length > 0 ? String(waiting.length) : '')}
        {waiting.length === 0 ? <Text dimColor>No session owes this one a reply.</Text> : null}
        {waiting.map(x => messageRow(E, act, x, `waiting-${x.id}`, '⧗', 'warning'))}
      </Box>
      <Box flexDirection="column" marginBottom={1}>
        {heading(E, 'Inbox', unread.length > 0 ? `${unread.length} new` : '')}
        {unread.length === 0 ? <Text dimColor>No new messages from other sessions.</Text> : null}
        {unread.map(x => messageRow(E, act, x, `msg-${x.id}`, '●', 'claude'))}
      </Box>
      {handled.length + sent.length === 0 ? null : (
        <Box flexDirection="column" marginBottom={1}>
          <Button key="toggle-handled" label="Handled and sent" plain onPress={() => act.toggleHandled()}>
            <Text dimColor>{`${m.view.showHandled ? '▾' : '▸'} Handled and sent  ${handled.length + sent.length}`}</Text>
          </Button>
          {m.view.showHandled ? handled.map(x => messageRow(E, act, x, `msg-${x.id}`, '✓')) : null}
          {m.view.showHandled ? sent.map(x => messageRow(E, act, x, `sent-${x.id}`, '→')) : null}
        </Box>
      )}
      <Box flexDirection="column">
        {heading(E, 'Sessions', m.peers.length > 0 ? String(m.peers.length) : '')}
        {m.peers.length === 0 ? <Text dimColor>None listed yet: Refresh asks ListAgents.</Text> : null}
        {m.peers.map(p => (
          <Button key={`peer-${p.name}`} plain onPress={() => act.compose(p.name)}>
            <Text>{`✉ ${p.name}`}</Text>
            <Text dimColor>{p.status !== '' ? `  ${p.status}` : ''}</Text>
          </Button>
        ))}
        <Box marginTop={1}>
          <Button key="refresh-messages" label="↻ Refresh" plain onPress={() => act.refreshMessages()} />
        </Box>
      </Box>
    </Box>
  )
}

export function messageDetail(E: ElementTable, m: PaneModel, act: PaneActions, entry: MessageEntry) {
  const { Box, Text, Button, Input } = E
  const isIn = entry.dir === 'in'
  const isWaiting = waitingOn(m.board.messages).some(x => x.id === entry.id)
  const isClipped = entry.text.length > MESSAGE_TEXT_KEPT

  return (
    <Box flexDirection="column">
      <Button key="message-back" label="← Messages" plain dimColor onPress={() => act.closeMessage()} />
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        <Text bold>{`${isIn ? 'From' : 'To'} ${entry.peer}`}</Text>
        <Text dimColor>{`${when(entry.at)} UTC${entry.address !== '' && entry.address !== entry.peer ? ` · ${entry.address}` : ''}`}</Text>
      </Box>
      <Text>{entry.text}</Text>
      {isClipped ? <Text dimColor>{`(the first ${MESSAGE_TEXT_KEPT} characters; the whole message is in the conversation)`}</Text> : null}
      <Box flexDirection="row" flexWrap="wrap" columnGap={3} marginTop={1}>
        {isIn ? (
          <Button key="message-handled" label={entry.isHandled ? 'Mark new' : 'Mark handled'} plain onPress={() => act.markHandled(entry.id)}>
            <Text color={entry.isHandled ? undefined : 'success'}>{entry.isHandled ? '● Mark new' : '✓ Mark handled'}</Text>
          </Button>
        ) : null}
        {isIn ? <Button key="ask-claude" label="Ask Claude to handle" plain onPress={() => act.askClaude(entry.id)} /> : null}
        {!isIn && (isWaiting || entry.isHandled) ? (
          <Button key="stop-waiting" label={entry.isHandled ? 'Wait again' : 'Stop waiting'} plain onPress={() => act.markHandled(entry.id)} />
        ) : null}
      </Box>
      <Box marginTop={1}>
        <Input
          key={`reply-${entry.id}`}
          label={isIn ? 'Reply' : 'Again'}
          placeholder={`a message to ${entry.peer}, Enter sends it`}
          submitLabel="send"
          value={m.draft(`reply-${entry.id}`, '')}
          onInput={text => act.draft(`reply-${entry.id}`, text)}
          onSubmit={text => act.reply(entry.id, text)}
        />
      </Box>
    </Box>
  )
}

export function composeView(E: ElementTable, m: PaneModel, act: PaneActions, to: string) {
  const { Box, Text, Button, Input } = E
  return (
    <Box flexDirection="column">
      <Button key="compose-back" label="← Messages" plain dimColor onPress={() => act.closeMessage()} />
      <Box marginTop={1} marginBottom={1}>
        <Text bold>{`New message to ${to}`}</Text>
      </Box>
      <Input
        key={`compose-${to}`}
        label="Message"
        rows={4}
        placeholder="Enter sends it"
        submitLabel="send"
        value={m.draft(`compose-${to}`, '')}
        onInput={text => act.draft(`compose-${to}`, text)}
        onSubmit={text => act.sendNew(to, text)}
      />
    </Box>
  )
}
