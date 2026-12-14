import { expect, test } from 'claude-code/testing'

import type { Finding } from '../types'
import { SEARCH_FINDINGS_SPEC, findingResultLine, isFindingId, searchFindings } from './findings'

const f = (id: string, fields: Partial<Finding> = {}): Finding => ({
  id,
  title: `Title ${id}`,
  detail: '',
  location: '',
  severity: 'medium',
  status: 'open',
  taskId: null,
  by: 'claude',
  at: '2026-12-01T00:00:00.000Z',
  closedBy: '',
  closeNote: '',
  closedAt: '',
  ...fields,
})

test('searchFindings: every word in any field, any case; one id finds that finding only', async () => {
  const findings = [
    f('f1', { title: 'Timeout in the poll', severity: 'high' }),
    f('f2', { detail: 'the POLL waits', location: 'poll.ts:4' }),
    f('f3', { title: 'Old', status: 'fixed', closeNote: 'PR #9 fixed the poll', closedBy: 'claude', closedAt: '2026-12-02T00:00:00.000Z' }),
    f('f12', { status: 'dismissed' }),
  ]
  expect(searchFindings(findings, 'poll').map(x => x.id)).toEqual(['f1', 'f2', 'f3'])
  expect(searchFindings(findings, 'poll high').map(x => x.id)).toEqual(['f1'])
  expect(searchFindings(findings, 'open poll').map(x => x.id)).toEqual(['f1', 'f2'])
  expect(searchFindings(findings, 'not a bug').map(x => x.id)).toEqual(['f12'])
  expect(searchFindings(findings, 'F1').map(x => x.id)).toEqual(['f1'])
  expect(searchFindings(findings, ' f12 ').map(x => x.id)).toEqual(['f12'])
  expect(searchFindings(findings, '   ')).toEqual([])
  expect(isFindingId('f3')).toBe(true)
  expect(isFindingId('f3 poll')).toBe(false)
})

test('findingResultLine: status, severity, when and by whom; in full it adds the detail, the task and the close', async () => {
  const open = f('f2', { title: 'Slow', location: 'a.ts:3', detail: 'grows\nwith rows', by: 'person' })
  expect(findingResultLine(open)).toBe('- f2 [open; medium; noted 2026-12-01 by the person] Slow at a.ts:3')
  expect(findingResultLine(open, true)).toBe('- f2 [open; medium; noted 2026-12-01 by the person] Slow at a.ts:3\n  Detail: grows\nwith rows')
  const closed = f('f3', { status: 'fixed', taskId: '7', closeNote: 'task #7 was completed', closedBy: 'task', closedAt: '2026-12-03T00:00:00.000Z' })
  expect(findingResultLine(closed, true)).toBe('- f3 [fixed; medium; noted 2026-12-01 by Claude] Title f3\n  Task: #7\n  Closed 2026-12-03 by its task: task #7 was completed')
  expect(findingResultLine(f('f4', { status: 'tasked', taskId: '2' }))).toBe('- f4 [made a task; medium; noted 2026-12-01 by Claude] Title f4')
  // Deferred: its schema costs nothing until Claude loads it.
  expect(SEARCH_FINDINGS_SPEC.isDeferred).toBe(true)
  expect(SEARCH_FINDINGS_SPEC.inputSchema.required).toEqual(['query'])
})
