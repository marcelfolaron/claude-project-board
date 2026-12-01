import { expect, test } from 'claude-code/testing'

import { asVersionedRead, parseProjectLog, pinChangeText, repoName } from './project'

test("a versioned read is told from 2.1.332's bare answer, which carries no version", async () => {
  expect(asVersionedRead({ value: { format: 1 }, version: 3 })).toEqual({ value: { format: 1 }, version: 3 })
  expect(asVersionedRead({ value: undefined, version: 0 })).toEqual({ value: undefined, version: 0 })
  // 2.1.332 answers the stored entry itself, or nothing.
  expect(asVersionedRead({ format: 1, repo: 'repo', decisions: [] })).toBe(null)
  expect(asVersionedRead(undefined)).toBe(null)
})

test('the project log entry, the repository name and the pin notes', async () => {
  expect(parseProjectLog({ format: 2, decisions: [] })).toBe('newer')
  expect(parseProjectLog(undefined)).toEqual([])
  expect(repoName('/Users/x/Source/cochat-open-webui/.git')).toBe('cochat-open-webui')
  expect(repoName('/srv/repos/board.git')).toBe('board')
  expect(pinChangeText('repo', [{ id: 'p1', line: 'a' }], [{ id: 'p1', line: 'a' }])).toBe(null)
})
