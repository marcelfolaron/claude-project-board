import { expect, test } from 'claude-code/testing'

import { expandHome, lineChanges, planFromRows } from './plan'

test('the plan file: the one ExitPlanMode saved, or a markdown file written in the plans folder', async () => {
  const use = (tool: string, input: Record<string, unknown>, result?: unknown) => ({ tool_use_id: tool, tool, input, text: 'ok', result })
  const rows = [
    { role: 'assistant' as const, text: '', toolUses: [use('Write', { file_path: '/cfg/plans/a.md' }), use('Edit', { file_path: '/repo/README.md' })] },
  ]
  expect(planFromRows(rows, '/cfg/plans')).toBe('/cfg/plans/a.md')
  const exit = [{ role: 'assistant' as const, text: '', toolUses: [use('ExitPlanMode', {}, { plan: '#', isAgent: false, filePath: '/cfg/plans/b.md' })] }]
  expect(planFromRows([...rows, ...exit], '/cfg/plans')).toBe('/cfg/plans/b.md')
  expect(planFromRows([{ role: 'assistant', text: '', toolUses: [use('Write', { file_path: '/cfg/plans-old/c.md' })] }], '/cfg/plans')).toBe(null)
})

test('a typed path and what an edit changed', async () => {
  expect(expandHome(' ~/notes/p.md ', '/home')).toBe('/home/notes/p.md')
  expect(expandHome('/abs/p.md', '/home')).toBe('/abs/p.md')
  expect(lineChanges('a\nb\nc', 'a\nc\nd\ne')).toEqual({ added: 2, removed: 1 })
})
