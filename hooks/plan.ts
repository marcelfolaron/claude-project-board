// Pure rules of the plan on the Project tab: which file plan mode wrote, as the
// conversation's rows show it, and what an edit changed.
import type { RowLike } from './messages'

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit'])

// The newest plan file the rows name: the file an ExitPlanMode call saved the
// plan to, or a markdown file Claude wrote or edited in the plans folder.
export function planFromRows(rows: readonly RowLike[], plansDir: string): string | null {
  let found: string | null = null
  const dir = plansDir.endsWith('/') ? plansDir : `${plansDir}/`
  for (const row of rows) {
    if (row.role !== 'assistant') continue
    for (const use of row.toolUses) {
      if (use.isError === true) continue
      const record = use.result as { filePath?: unknown } | undefined
      if (use.tool === 'ExitPlanMode' && typeof record?.filePath === 'string' && record.filePath !== '') {
        found = record.filePath
        continue
      }
      const path = use.input.file_path
      if (EDIT_TOOLS.has(use.tool) && typeof path === 'string' && path.startsWith(dir) && path.endsWith('.md')) found = path
    }
  }
  return found
}

// `~` and `~/…` as the home folder; any other path as typed.
export function expandHome(path: string, home: string): string {
  const typed = path.trim()
  if (typed === '~') return home
  if (typed.startsWith('~/')) return `${home}/${typed.slice(2)}`
  return typed
}

// How many lines an edit added and removed, counted as lines (a moved line is
// one removed and one added).
export function lineChanges(before: string, after: string): { added: number; removed: number } {
  const count = (text: string) => {
    const lines = new Map<string, number>()
    for (const line of text.split('\n')) lines.set(line, (lines.get(line) ?? 0) + 1)
    return lines
  }
  const was = count(before)
  const now = count(after)
  let added = 0
  let removed = 0
  for (const [line, n] of now) added += Math.max(0, n - (was.get(line) ?? 0))
  for (const [line, n] of was) removed += Math.max(0, n - (now.get(line) ?? 0))
  return { added, removed }
}
