import { expect, test } from 'claude-code/testing'

import type { MessageEntry } from '../types'
import { clip, messagesFromRows, parseIncoming, peerName, peersFromListing, waitingOn } from './messages'

const entry = (id: string, dir: 'in' | 'out', peer: string, address = '', isHandled = false): MessageEntry => ({
  id,
  dir,
  peer,
  address,
  text: id,
  at: '',
  isHandled,
})

test('a cross-session message gives its sender; a subagent message is no peer message', async () => {
  const text =
    'Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/cc-socks/9.sock" from-name="docs-session" from-mode="prompting">\nLine one\nLine two\n</cross-session-message>'
  expect(parseIncoming(text)).toEqual({ peer: 'docs-session', address: 'uds:/tmp/cc-socks/9.sock', body: 'Line one\nLine two' })
  expect(parseIncoming('Another Claude session sent a message:\n<agent-message from="a1">done</agent-message>')).toBe(null)
  expect(parseIncoming('plain prompt')).toBe(null)
})

test('a send counts when it reached another session, once; text is kept to 500 characters', async () => {
  const rows = [
    {
      role: 'assistant' as const,
      text: '',
      toolUses: [
        { tool_use_id: 't1', tool: 'SendMessage', input: { to: 'docs [ab12]', message: 'x'.repeat(600) }, text: "→ docs; in that session's inbox" },
        { tool_use_id: 't2', tool: 'SendMessage', input: { to: 'a1', message: 'go' }, text: 'Resuming agent a1' },
        { tool_use_id: 't3', tool: 'SendMessage', input: { to: 'docs', message: 'no' }, text: 'nobody by that name', isError: true as const },
      ],
    },
  ]
  const found = messagesFromRows(rows, new Set(), 'now')
  expect(found.map(m => [m.id, m.peer, m.text.length])).toEqual([['t1', 'docs', 501]])
  expect(messagesFromRows(rows, new Set(['t1']), 'now')).toEqual([])
  expect(clip('short')).toBe('short')
  expect(peerName('docs [ab12]')).toBe('docs')
})

test('waiting on: the newest send to a session with no answer after it, unless the person stopped waiting', async () => {
  expect(waitingOn([entry('o1', 'out', 'docs'), entry('o2', 'out', 'docs')]).map(m => m.id)).toEqual(['o2'])
  expect(waitingOn([entry('o1', 'out', 'docs'), entry('i1', 'in', 'docs')])).toEqual([])
  // A send to an address and the answer from it, which names the session.
  expect(waitingOn([entry('o1', 'out', 'uds:/s.sock', 'uds:/s.sock'), entry('i1', 'in', 'docs', 'uds:/s.sock')])).toEqual([])
  expect(waitingOn([entry('i1', 'in', 'docs'), entry('o1', 'out', 'docs')]).map(m => m.id)).toEqual(['o1'])
  expect(waitingOn([entry('o1', 'out', 'docs', '', true)])).toEqual([])
})

test('the ListAgents answer becomes the session list', async () => {
  const result = { sections: [{ kind: 'sessions', rows: [{ name: 'docs', ref: 'r1', status: 'idle' }, { ref: 'nameless' }] }] }
  expect(peersFromListing(result)).toEqual([{ name: 'docs', ref: 'r1', kind: 'sessions', status: 'idle' }])
  expect(peersFromListing(undefined)).toEqual([])
})
