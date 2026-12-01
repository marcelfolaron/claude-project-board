import { expect, test } from 'claude-code/testing'

import { appendDecisions, decisionInput, decisionsFromRows, pageOf } from './decisions'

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
