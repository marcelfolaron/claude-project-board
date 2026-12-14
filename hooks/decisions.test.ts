import { expect, test } from 'claude-code/testing'

import { appendDecisions, decisionInput, decisionResultLine, decisionsFromRows, holdsEveryWord, isIdQuery, pageOf, searchDecisions } from './decisions'

const asked = {
  role: 'assistant' as const,
  text: '',
  toolUses: [
    {
      tool_use_id: 'q1',
      tool: 'AskUserQuestion',
      input: {},
      result: {
        questions: [
          { question: 'Where should it live?', header: 'Home', options: [{ label: 'Own repo (Recommended)', description: 'A new repo' }, { label: 'quota-rotate', description: 'Beside quota' }], multiSelect: false },
          { question: 'Not answered?', header: 'X', options: [], multiSelect: false },
        ],
        answers: { 'Where should it live?': 'Own repo (Recommended)' },
        annotations: { 'Where should it live?': { notes: 'keep it apart' } },
      },
    },
  ],
}

test('an AskUserQuestion answer is logged as the person decided it, once', async () => {
  const found = decisionsFromRows([asked], 'now')
  expect(found).toHaveLength(1)
  expect(found[0]).toMatchObject({
    sourceId: 'q1#0',
    question: 'Where should it live?',
    answer: 'Own repo (Recommended)',
    recommendation: 'Own repo (Recommended)',
    words: 'keep it apart',
    by: 'question',
    status: 'decided',
    isConfirmed: true,
  })
  const log = appendDecisions([], found)
  expect(log.map(d => d.id)).toEqual(['d1'])
  expect(appendDecisions(log, found)).toEqual(log)
})

test('log_decision: a recorded decision needs the words; an open question needs two options', async () => {
  expect(decisionInput({ question: '' }, 'now')).toBe('A decision needs its question.')
  expect(decisionInput({ question: 'Q', answer: 'A' }, 'now')).toContain('`quote`')
  expect(decisionInput({ question: 'Q', options: [{ label: 'A' }] }, 'now')).toContain('two options')
  expect(decisionInput({ question: 'Q', answer: 'A', quote: 'yes A' }, 'now')).toMatchObject({ status: 'decided', by: 'claude', isConfirmed: false, words: 'yes A' })
  expect(decisionInput({ question: 'Q', options: [{ label: 'A', effect: 'a' }, { label: 'B' }], recommendation: 'A' }, 'now')).toMatchObject({
    status: 'open',
    answer: '',
    options: [{ label: 'A', effect: 'a' }, { label: 'B', effect: '' }],
  })
})

test('a page is held inside the pages there are', async () => {
  const list = [1, 2, 3, 4, 5, 6, 7]
  expect(pageOf(list, 0, 3)).toEqual({ items: [1, 2, 3], page: 0, pages: 3 })
  expect(pageOf(list, 9, 3)).toEqual({ items: [7], page: 2, pages: 3 })
  expect(pageOf(list, 0, -4)).toMatchObject({ items: [1], pages: 7 })
  expect(pageOf([], 0, 5)).toEqual({ items: [], page: 0, pages: 1 })
})

test("log_decision with an id records the person's chat answer to that entry, with their words", async () => {
  expect(decisionInput({ id: 'd3', answer: 'a', quote: '1a, 2 yes' }, 'now')).toEqual({ answerTo: 'd3', answer: 'a', words: '1a, 2 yes' })
  expect(decisionInput({ id: 'd3', answer: 'a' }, 'now')).toContain('`quote`')
})

test('search: every word, any case, over question, answer, words and options; each result says where it stands', async () => {
  const at = '2026-12-01T10:00:00.000Z'
  const base = { sourceId: '', options: [], recommendation: '', words: '', isConfirmed: true, at, decidedAt: at, movedTo: '' }
  const log = [
    { ...base, id: 'd1', question: 'Decision log scope?', answer: 'Per project', status: 'decided' as const, by: 'question' as const },
    { ...base, id: 'd2', question: 'Page size?', answer: 'Fit the pane', status: 'decided' as const, by: 'claude' as const, isConfirmed: false, words: 'make it pageable' },
    { ...base, id: 'd3', question: 'Weekly restart?', answer: '', status: 'open' as const, by: 'claude' as const, options: [{ label: 'Yes', effect: 'covers unused papers' }, { label: 'No', effect: '' }], decidedAt: '' },
    { ...base, id: 'd4', question: 'Old log scope?', answer: 'Per session', status: 'withdrawn' as const, by: 'person' as const },
  ]
  expect(searchDecisions(log, 'LOG scope').map(d => d.id)).toEqual(['d1', 'd4'])
  expect(searchDecisions(log, 'unused papers').map(d => d.id)).toEqual(['d3'])
  expect(searchDecisions(log, 'pageable').map(d => d.id)).toEqual(['d2'])
  expect(searchDecisions(log, '   ')).toEqual([])
  // Words that sit in different entries match none: every word must be in one.
  expect(searchDecisions(log, 'scope pane')).toEqual([])
  // A query that is one id gives that decision and no other, whatever its words hold.
  expect(searchDecisions(log, 'd3').map(d => d.id)).toEqual(['d3'])
  expect(searchDecisions(log, ' D3 ').map(d => d.id)).toEqual(['d3'])
  expect(searchDecisions([...log, { ...log[0]!, id: 'd30' }], 'd3').map(d => d.id)).toEqual(['d3'])
  expect(searchDecisions(log, 'd99')).toEqual([])
  expect(decisionResultLine(log[0]!)).toBe("- d1 [decided; the person's answer to a question; 2026-12-01] Decision log scope? → Per project")
  expect(decisionResultLine(log[1]!)).toContain('[decided, not yet confirmed by the person; recorded by Claude;')
  expect(decisionResultLine(log[2]!)).toContain('[open, waits for the person;')
  expect(decisionResultLine(log[3]!)).toContain('[withdrawn, no longer stands;')
})

test('a search by id gives the options with what each does and the recommendation; a search by words does not', async () => {
  const d = {
    id: 'd4',
    sourceId: '',
    question: 'Release?',
    options: [
      { label: 'Now', effect: 'merge and tag' },
      { label: 'Wait', effect: '' },
    ],
    recommendation: 'Now',
    status: 'decided' as const,
    answer: 'Now',
    words: '',
    by: 'question' as const,
    isConfirmed: true,
    at: '2026-12-01T00:00:00.000Z',
    decidedAt: '2026-12-01T00:00:00.000Z',
    movedTo: '',
  }
  expect(decisionResultLine(d)).toBe("- d4 [decided; the person's answer to a question; 2026-12-01] Release? → Now")
  expect(decisionResultLine(d, true)).toBe("- d4 [decided; the person's answer to a question; 2026-12-01] Release? → Now\n  Options:\n  - Now: merge and tag\n  - Wait\n  Recommended: Now")
  expect(decisionResultLine({ ...d, options: [], recommendation: '' }, true)).toBe(decisionResultLine(d))
  expect(isIdQuery(' D4 ')).toBe(true)
  expect(isIdQuery('d4 release')).toBe(false)
  expect(holdsEveryWord('Merge AND tag', 'tag merge')).toBe(true)
  expect(holdsEveryWord('Merge', 'merge tag')).toBe(false)
  expect(holdsEveryWord('Merge', '  ')).toBe(false)
})
