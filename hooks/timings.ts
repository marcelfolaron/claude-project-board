// Pure rules of the optional timings (option `timings`, off by default): how
// long the board's hooks and polls take, and how big its notes to Claude and
// its file writes are. Only these fixed labels, counts, milliseconds and sizes
// are kept: never a text, a path or a name from the board.

export type TimingLabel =
  // A main turn's start: the scan of the new rows, then the sync.
  | 'turn.start'
  | 'scan'
  | 'sync'
  // The writes and polls the board runs.
  | 'board.write'
  | 'tasks.poll'
  | 'requests.poll'
  | 'presence'
  | 'prs.refresh'
  // The notes the board adds to the conversation, by kind: size only.
  | 'note.definition'
  | 'note.change'
  | 'note.tools'
  | 'note.pins'
  | 'note.merge'
  | 'note.agents'
  | 'note.nudge'

// One label's sums since the board started: how often, how long in all and at
// most (ms), how big in all and at most (characters or bytes).
export type OpTiming = { n: number; ms: number; maxMs: number; size: number; maxSize: number }
export type Timings = Partial<Record<TimingLabel, OpTiming>>

const round = (ms: number): number => Math.round(ms * 10) / 10

// The sums with one more run of `label` added.
export function addTiming(timings: Timings, label: TimingLabel, ms: number, size = 0): Timings {
  const was = timings[label] ?? { n: 0, ms: 0, maxMs: 0, size: 0, maxSize: 0 }
  const took = Math.max(0, Number.isFinite(ms) ? ms : 0)
  return {
    ...timings,
    [label]: { n: was.n + 1, ms: round(was.ms + took), maxMs: round(Math.max(was.maxMs, took)), size: was.size + size, maxSize: Math.max(was.maxSize, size) },
  }
}

// The file the board writes once a minute while the option is on: one file a
// session, written whole, so it stays the same size however long it runs.
export function timingsFileText(sessionId: string, boardVersion: string, since: string, at: string, timings: Timings): string {
  return `${JSON.stringify({ sessionId, boardVersion, since, at, ops: timings }, null, 2)}\n`
}
