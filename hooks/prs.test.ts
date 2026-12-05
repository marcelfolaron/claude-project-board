import { expect, test } from 'claude-code/testing'

import { applyPrView, checksSummary, mergeTargets, mergedSince, newPr, prsFromRows, prTarget, verdictOf } from './prs'
import { byUrgency, closedByTasks, closedFinding, closeInput, findingInput, findingTask, newFindingId, reopenedFinding } from './findings'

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
  const f = (id: string, severity: 'low' | 'medium' | 'high') => ({ id, title: id, detail: '', location: '', severity, status: 'open' as const, taskId: null, by: 'claude' as const, at: '', closedBy: '' as const, closeNote: '', closedAt: '' })
  expect(newFindingId([f('f1', 'low'), f('f7', 'low')])).toBe('f8')
  expect(findingInput({ title: '  ' })).toBe('A finding needs a title.')
  expect(findingInput({ title: 'x', severity: 'urgent' })).toMatchObject({ title: 'x', severity: 'medium' })
  expect(findingTask({ ...f('f2', 'high'), title: 'Leak', detail: 'grows', location: 'a.ts:3' })).toEqual({
    subject: 'Leak',
    description: 'grows\n\nWhere: a.ts:3\n\nFrom finding f2 (high) on the project board.',
  })
  expect(byUrgency([f('f1', 'low'), f('f2', 'high'), f('f3', 'medium')]).map(x => x.id)).toEqual(['f2', 'f3', 'f1'])
})

test('closing findings: the input, fixed or not a bug, reopen, and a completed task closes its finding', async () => {
  const f = (id: string, fields: Record<string, unknown> = {}) =>
    ({ id, title: id, detail: '', location: '', severity: 'medium' as const, status: 'open' as const, taskId: null, by: 'claude' as const, at: '', closedBy: '' as const, closeNote: '', closedAt: '', ...fields }) as Parameters<typeof closedFinding>[0]
  expect(closeInput({ id: '3', outcome: 'fixed', note: 'x' })).toBe('Give the id of the finding to close, as the Bugs tab shows it (f3).')
  expect(closeInput({ id: 'f3', outcome: 'done', note: 'x' })).toBe('Say how it closes: outcome fixed or not_a_bug.')
  expect(closeInput({ id: 'f3', outcome: 'fixed', note: '  ' })).toBe('Say why it closes in note: the PR or commit that fixed it, or why it is not a bug.')
  expect(closeInput({ id: ' f3 ', outcome: 'not_a_bug', note: ' works as meant ' })).toEqual({ id: 'f3', outcome: 'not_a_bug', note: 'works as meant' })

  expect(closedFinding(f('f1'), 'fixed', 'PR #12', 'claude', 't1')).toMatchObject({ status: 'fixed', closedBy: 'claude', closeNote: 'PR #12', closedAt: 't1' })
  expect(closedFinding(f('f1'), 'not_a_bug', 'by design', 'claude', 't1')).toMatchObject({ status: 'dismissed', closedBy: 'claude', closeNote: 'by design' })
  expect(reopenedFinding(f('f1', { status: 'fixed', taskId: '5', closedBy: 'task', closeNote: 'task #5 was completed', closedAt: 't1' }))).toEqual(f('f1'))

  const held = [f('f1', { status: 'tasked', taskId: '5' }), f('f2', { status: 'tasked', taskId: '6' }), f('f3', { status: 'tasked', taskId: '7' }), f('f4')]
  const tasks = [
    { id: '5', status: 'completed' as const },
    { id: '6', status: 'in_progress' as const },
  ]
  const done = closedByTasks(held, tasks, 't2')
  expect(done.closed.map(x => x.id)).toEqual(['f1'])
  expect(done.findings[0]).toMatchObject({ status: 'fixed', taskId: '5', closedBy: 'task', closeNote: 'task #5 was completed', closedAt: 't2' })
  // In progress, gone from the list (deleted), or never a task: nothing closes.
  expect(done.findings.slice(1)).toEqual(held.slice(1))
})

test('mergeTargets reads the PRs a command merges; a variable or no PR is unresolved; no gh pr merge is null', async () => {
  expect(mergeTargets('gh pr merge 4661 --merge --subject "Merge pull request #4661 from x" 2>&1 | tail -3')).toEqual({ targets: ['4661'], isUnresolved: false })
  expect(mergeTargets('gh pr merge 4906 --merge --match-head-commit 607541d86d$(git rev-parse x | cut -c11-)')).toEqual({ targets: ['4906'], isUnresolved: false })
  expect(mergeTargets('gh pr merge -R CoChatAI/companion 37 --merge')).toEqual({ targets: ['https://github.com/CoChatAI/companion/pull/37'], isUnresolved: false })
  expect(mergeTargets('gh pr merge --repo=o/r #5 --squash')).toEqual({ targets: ['https://github.com/o/r/pull/5'], isUnresolved: false })
  expect(mergeTargets(`gh pr merge ${URL} --merge`)).toEqual({ targets: [URL], isUnresolved: false })
  expect(mergeTargets('gh pr merge o/r#9')).toEqual({ targets: ['https://github.com/o/r/pull/9'], isUnresolved: false })
  expect(mergeTargets('gh pr merge 1 --merge && gh pr merge 2 --merge; gh pr merge 1')).toEqual({ targets: ['1', '2'], isUnresolved: false })
  expect(mergeTargets('for n in 1 2; do gh pr merge "$n" --merge; done')).toEqual({ targets: [], isUnresolved: true })
  expect(mergeTargets('gh pr merge --squash')).toEqual({ targets: [], isUnresolved: true })
  expect(mergeTargets('gh pr merge 3 && gh pr merge ${pr%%:*}')).toEqual({ targets: ['3'], isUnresolved: true })
  expect(mergeTargets('gh pr view 5 --json state')).toBeNull()
  expect(mergeTargets("echo 'gh pr merge 5'")).toBeNull()
})

test('mergedSince takes a PR merged from the start of the command on, counted in whole seconds', async () => {
  const start = Date.parse('2026-12-02T15:00:05.800Z')
  const view = (state: string, mergedAt: string | null) => ({ number: 7, title: 'T', url: URL, state, mergedAt })
  expect(mergedSince(view('MERGED', '2026-12-02T15:00:05Z'), start)).toEqual({ url: URL, number: 7, title: 'T' })
  expect(mergedSince(view('MERGED', '2026-12-02T15:00:04Z'), start)).toBeNull()
  expect(mergedSince(view('OPEN', null), start)).toBeNull()
  expect(mergedSince(null, start)).toBeNull()
})
