import { expect, test } from 'claude-code/testing'

import { addTiming, timingsFileText } from './timings'

test('addTiming sums each label: runs, ms (rounded to 0.1, never below 0), the most, sizes', async () => {
  let t = addTiming({}, 'scan', 1.26)
  t = addTiming(t, 'scan', 3.04, 10)
  t = addTiming(t, 'note.definition', 0, 6200)
  t = addTiming(t, 'scan', Number.NaN)
  t = addTiming(t, 'scan', -5)
  expect(t).toEqual({
    scan: { n: 4, ms: 4.3, maxMs: 3, size: 10, maxSize: 10 },
    'note.definition': { n: 1, ms: 0, maxMs: 0, size: 6200, maxSize: 6200 },
  })
})

test('the timings file holds the session, the version, the window and the sums, nothing else', async () => {
  const text = timingsFileText('s1', '0.11.0', '2026-12-14T00:00:00.000Z', '2026-12-14T00:01:00.000Z', addTiming({}, 'board.write', 2, 900))
  expect(JSON.parse(text)).toEqual({
    sessionId: 's1',
    boardVersion: '0.11.0',
    since: '2026-12-14T00:00:00.000Z',
    at: '2026-12-14T00:01:00.000Z',
    ops: { 'board.write': { n: 1, ms: 2, maxMs: 2, size: 900, maxSize: 900 } },
  })
  expect(text.endsWith('}\n')).toBe(true)
})
