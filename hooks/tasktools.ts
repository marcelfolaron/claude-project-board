// The task tools (TaskCreate, TaskUpdate, TaskList, TaskGet). Since Claude Code
// 2.1.233 they are left out on newer models unless CLAUDE_CODE_ENABLE_TODO_TOOLS
// is set, so a new install has a board and no tasks. The board reads whether the
// model has them (TaskCreate in `$.tool.list()`), and the Tasks tab's Turn on
// button sets the variable in the session's settings.json.

export const TASK_TOOLS_ENV = 'CLAUDE_CODE_ENABLE_TODO_TOOLS'

// The line the person adds by hand when the board cannot write it.
export const TASK_TOOLS_LINE = `"env": { "${TASK_TOOLS_ENV}": "1" }`

// What the pane and the board CLI answer a task add while the tools are off.
export const TASK_TOOLS_OFF = `The task tools are off in this session: on this model Claude Code offers them only with ${TASK_TOOLS_ENV}=1. The board's Tasks tab turns it on.`

export const hasTaskTools = (names: readonly string[]): boolean => names.includes('TaskCreate')

// The indent of the file's first indented line: a tab, or its count of spaces (2 when none).
function indentOf(text: string): string | number {
  const lead = /\n([ \t]+)\S/.exec(text)?.[1]
  if (lead === undefined) return 2
  return lead.startsWith('\t') ? '\t' : lead.length
}

// The settings file with the variable set: the new text, `isOn` when it is set
// already, or why the board does not write it. Only `env.<variable>` changes;
// every other key, its order, the indent and the last newline stay. A file that
// is not a plain JSON object is never written: a broken settings.json turns off
// every setting in it.
export function settingsWithTaskTools(text: string | null): { text: string } | { isOn: true } | { refusal: string } {
  if (text === null) return { text: `${JSON.stringify({ env: { [TASK_TOOLS_ENV]: '1' } }, null, 2)}\n` }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { refusal: 'it is not plain JSON' }
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { refusal: 'it does not hold a JSON object' }
  const env = (data as Record<string, unknown>).env
  if (env !== undefined && (env === null || typeof env !== 'object' || Array.isArray(env))) return { refusal: 'its "env" is not an object' }
  const held = (env ?? {}) as Record<string, unknown>
  if (held[TASK_TOOLS_ENV] === '1') return { isOn: true }
  const next = { ...(data as Record<string, unknown>), env: { ...held, [TASK_TOOLS_ENV]: '1' } }
  return { text: JSON.stringify(next, null, indentOf(text)) + (text.endsWith('\n') ? '\n' : '') }
}
