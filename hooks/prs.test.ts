import { expect, test } from 'claude-code/testing'

import { applyPrView, checksSummary, newPr, prsFromRows, prTarget, verdictOf } from './prs'
import { byUrgency, findingInput, findingTask, newFindingId } from './findings'

const URL = 'https://github.com/example-org/example-app/pull/6412'

test('a gh pr create adds the PR it printed; other commands and known PRs add none', async () => {
  const bash = (id: string, command: string, text: string) => ({ tool_use_id: id, tool: 'Bash', input: { command }, text })
  const rows = [
    {
      role: 'assistant' as const,
      text: '',
      toolUses: [
        bash('b1', 'gh pr create --title x --body-file b.md', `Creating pull request\n${URL}\n`),
        bash('b2', `gh pr view ${URL.replace('6412', '6000')}`, URL.replace('6412', '6000')),
        bash('b3', 'gh pr create', URL),
      ],
    },
  ]
  expect(prsFromRows(rows, new Set()).map(pr => [pr.repo, pr.number])).toEqual([['example-org/example-app', 6412]])
  expect(prsFromRows(rows, new Set([URL]))).toEqual([])
})

test('a typed PR: a URL, owner/repo#n, or a number', async () => {
  expect(prTarget(` ${URL} `)).toBe(URL)
  expect(prTarget('example-org/example-app#6412')).toBe(URL)
  expect(prTarget('#6412')).toBe('6412')
  expect(prTarget('soon')).toBe(null)
})

test('checks, review and the newest Codex verdict come from gh pr view', async () => {
  expect(
    checksSummary([
      { conclusion: 'SUCCESS', status: 'COMPLETED' },
      { conclusion: 'FAILURE' },
      { conclusion: '', status: 'IN_PROGRESS' },
      { state: 'PENDING' },
      { state: 'SUCCESS' },
    ]),
  ).toEqual({ pass: 2, fail: 1, pending: 2 })
  const reviews = [
    { body: '## Codex review\n\n### 🔴 Changes needed\n- x', submittedAt: '2026-11-30T10:00:00Z' },
    { body: '## Codex review\n\n### 🟢 Approval recommended', submittedAt: '2026-11-30T12:00:00Z' },
    { body: 'LGTM', submittedAt: '2026-11-30T13:00:00Z' },
  ]
  expect(verdictOf(reviews, '## Codex review')).toBe('🟢 Approval recommended')
  expect(verdictOf(reviews, '## Other')).toBe('')
  const pr = applyPrView(newPr('6412', '', 0), { url: URL, number: 6412, title: 'Fix', state: 'OPEN', isDraft: true, reviewDecision: 'REVIEW_REQUIRED', reviews }, '## Codex review', 'now')
  expect(pr).toMatchObject({ url: URL, repo: 'example-org/example-app', number: 6412, isDraft: true, verdict: '🟢 Approval recommended', checkedAt: 'now', error: '' })
})

test('findings: ids, input, the task a finding becomes, high first', async () => {
  const f = (id: string, severity: 'low' | 'medium' | 'high') => ({ id, title: id, detail: '', location: '', severity, status: 'open' as const, taskId: null, by: 'claude' as const, at: '' })
  expect(newFindingId([f('f1', 'low'), f('f7', 'low')])).toBe('f8')
  expect(findingInput({ title: '  ' })).toBe('A finding needs a title.')
  expect(findingInput({ title: 'x', severity: 'urgent' })).toMatchObject({ title: 'x', severity: 'medium' })
  expect(findingTask({ ...f('f2', 'high'), title: 'Leak', detail: 'grows', location: 'a.ts:3' })).toEqual({
    subject: 'Leak',
    description: 'grows\n\nWhere: a.ts:3\n\nFrom finding f2 (high) on the project board.',
  })
  expect(byUrgency([f('f1', 'low'), f('f2', 'high'), f('f3', 'medium')]).map(x => x.id)).toEqual(['f2', 'f3', 'f1'])
})
