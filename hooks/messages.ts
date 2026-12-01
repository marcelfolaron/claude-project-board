// Pure rules of the Messages tab: what a conversation row says about messages
// between this session and other sessions, and whom the session waits on.
import type { MessageEntry, Peer } from '../types'

// A message keeps its first 500 characters (a fixed choice); the full text
// stays in the transcript.
export const MESSAGE_TEXT_KEPT = 500

export const clip = (text: string): string => (text.length > MESSAGE_TEXT_KEPT ? `${text.slice(0, MESSAGE_TEXT_KEPT)}…` : text)

// The part of a conversation row the board reads, as `$.session.messages` gives it.
export type RowLike = {
  role: 'user' | 'assistant'
  text: string
  uuid?: string
  toolUses: readonly { tool_use_id: string; tool: string; input: Record<string, unknown>; text?: string; isError?: true; result?: unknown; agentId?: string }[]
}

const attr = (attrs: string, name: string): string => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? ''

// A message another session sent, as the engine frames it for the model:
// `<cross-session-message from="uds:…" from-name="…">body</cross-session-message>`.
// A subagent's `<agent-message>` is this session's own work, not a peer's.
export function parseIncoming(text: string): { peer: string; address: string; body: string } | null {
  const found = /<cross-session-message\b([^>]*)>\n?([\s\S]*?)\n?(?:<\/cross-session-message>|$)/.exec(text)
  if (!found) return null
  const attrs = found[1] ?? ''
  const address = attr(attrs, 'from')
  const peer = attr(attrs, 'from-name') || address || 'another session'
  return { peer, address, body: (found[2] ?? '').trim() }
}

// A send's recipient as ListAgents names it, less a ` [ref]` the model added.
export const peerName = (to: string): string => to.replace(/\s*\[[^\]]*\]\s*$/, '').trim()

const isAddress = (to: string): boolean => /^(uds|bridge):/.test(to)

// SendMessage answers a send to another session with where it waits ("in that
// session's inbox"); one to this session's own agent says it resumed or queued
// it for that agent.
export const isSessionSend = (resultText: string): boolean => /session's inbox|another Claude session/.test(resultText)

// The messages the rows hold that the board has not logged yet.
export function messagesFromRows(rows: readonly RowLike[], known: ReadonlySet<string>, at: string): MessageEntry[] {
  const found: MessageEntry[] = []
  for (const row of rows) {
    if (row.role === 'user' && row.uuid !== undefined && !known.has(row.uuid)) {
      const incoming = parseIncoming(row.text)
      if (incoming) {
        found.push({ id: row.uuid, dir: 'in', peer: incoming.peer, address: incoming.address, text: clip(incoming.body), at, isHandled: false })
      }
    }
    if (row.role !== 'assistant') continue
    for (const use of row.toolUses) {
      if (use.tool !== 'SendMessage' || use.isError === true || known.has(use.tool_use_id)) continue
      const to = use.input.to
      const message = use.input.message
      if (typeof to !== 'string' || typeof message !== 'string' || !isSessionSend(use.text ?? '')) continue
      const name = peerName(to)
      found.push({ id: use.tool_use_id, dir: 'out', peer: name, address: isAddress(name) ? name : '', text: clip(message), at, isHandled: false })
    }
  }
  return found
}

// Whether two entries are the same other session: a name or address of one is
// a name or address of the other (a send to `uds:…` and the reply from it).
export function samePeer(a: MessageEntry, b: MessageEntry): boolean {
  const ofA = [a.peer, a.address].filter(x => x !== '')
  return [b.peer, b.address].some(x => x !== '' && ofA.includes(x))
}

// The sessions this one waits on: the newest message sent to each, when nothing
// came back from that session after it and the person did not stop waiting.
export function waitingOn(messages: readonly MessageEntry[]): MessageEntry[] {
  const waiting: MessageEntry[] = []
  messages.forEach((entry, at) => {
    if (entry.dir !== 'out' || entry.isHandled) return
    const later = messages.slice(at + 1)
    if (later.some(other => other.dir === 'out' && samePeer(other, entry))) return
    if (later.some(other => other.dir === 'in' && samePeer(other, entry))) return
    waiting.push(entry)
  })
  return waiting
}

// The address a reply goes to: the one the message came from, else its name.
export const replyTarget = (entry: MessageEntry): string => (entry.address !== '' ? entry.address : entry.peer)

// ListAgents' structured answer, as rows the pane lists.
export function peersFromListing(result: unknown): Peer[] {
  const sections = (result as { sections?: unknown } | undefined)?.sections
  if (!Array.isArray(sections)) return []
  const peers: Peer[] = []
  for (const section of sections as { kind?: unknown; rows?: unknown }[]) {
    if (!Array.isArray(section.rows)) continue
    for (const row of section.rows as Record<string, unknown>[]) {
      const name = typeof row.name === 'string' ? row.name : ''
      if (name === '') continue
      peers.push({
        name,
        ref: typeof row.ref === 'string' ? row.ref : '',
        kind: typeof section.kind === 'string' ? section.kind : '',
        status: typeof row.status === 'string' ? row.status : '',
      })
    }
  }
  return peers
}
