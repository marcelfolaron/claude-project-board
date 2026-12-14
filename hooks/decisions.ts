// Pure rules of the decision log: what an AskUserQuestion answer in the rows
// logs, what log_decision takes, and how the Decisions tab pages its list.
import type { Decision, DecisionOption, ProjectDecision } from '../types'
import type { RowLike } from './messages'

// A decision as found or given, before the log numbers it.
export type NewDecision = Omit<Decision, 'id' | 'movedTo'> & { movedTo?: string }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const str = (value: unknown): string => (typeof value === 'string' ? value : '')

export function newDecisionId(decisions: readonly Decision[]): string {
  const used = decisions.map(d => Number(/^d(\d+)$/.exec(d.id)?.[1] ?? 0))
  return `d${Math.max(0, ...used) + 1}`
}

// Numbers new entries after the ones the log holds, leaving out any whose
// source the log has already.
export function appendDecisions(log: readonly Decision[], found: readonly NewDecision[]): Decision[] {
  const next = [...log]
  for (const d of found) {
    if (d.sourceId !== '' && next.some(x => x.sourceId === d.sourceId)) continue
    next.push({ movedTo: '', ...d, id: newDecisionId(next) })
  }
  return next
}

// The questions the person answered through AskUserQuestion: the tool's record
// holds each question, its options and the answer by question text.
export function decisionsFromRows(rows: readonly RowLike[], at: string): NewDecision[] {
  const found: NewDecision[] = []
  for (const row of rows) {
    if (row.role !== 'assistant') continue
    for (const use of row.toolUses) {
      if (use.tool !== 'AskUserQuestion' || use.isError === true || !isRecord(use.result)) continue
      const questions = Array.isArray(use.result.questions) ? use.result.questions.filter(isRecord) : []
      const answers = isRecord(use.result.answers) ? use.result.answers : {}
      const annotations = isRecord(use.result.annotations) ? use.result.annotations : {}
      questions.forEach((q, n) => {
        const question = str(q.question)
        const answer = str(answers[question])
        if (question === '' || answer === '') return
        const options: DecisionOption[] = (Array.isArray(q.options) ? q.options.filter(isRecord) : []).map(o => ({
          label: str(o.label),
          effect: str(o.description),
        }))
        const note = annotations[question]
        found.push({
          sourceId: `${use.tool_use_id}#${n}`,
          question,
          options,
          recommendation: options.find(o => /\(recommended\)\s*$/i.test(o.label))?.label ?? '',
          status: 'decided',
          answer,
          words: isRecord(note) ? str(note.notes) : '',
          by: 'question',
          isConfirmed: true,
          at,
          decidedAt: at,
        })
      })
    }
  }
  return found
}

// The person's answer to a decision already in the log, given in chat and
// recorded by Claude against its id.
export type DecisionAnswer = { answerTo: string; answer: string; words: string }

// log_decision's input, checked; a string says what is wrong. With `id` it
// records the person's answer to that entry; with an answer it records a
// decision the person gave (unconfirmed until they confirm it); without one it
// asks them an open question.
export function decisionInput(input: Record<string, unknown>, at: string): NewDecision | DecisionAnswer | string {
  const answerTo = str(input.id).trim()
  if (answerTo !== '') {
    const answer = str(input.answer).trim()
    const words = str(input.quote).trim()
    if (answer === '' || words === '') return `To record the person's answer to ${answerTo}, give \`answer\` and their words as \`quote\`, as they wrote them.`
    return { answerTo, answer, words }
  }
  const question = str(input.question).trim()
  if (question === '') return 'A decision needs its question.'
  const options: DecisionOption[] = (Array.isArray(input.options) ? input.options.filter(isRecord) : [])
    .map(o => ({ label: str(o.label).trim(), effect: str(o.effect).trim() }))
    .filter(o => o.label !== '')
  const answer = str(input.answer).trim()
  const words = str(input.quote).trim()
  if (answer !== '' && words === '') return "A decision the person gave needs their words as `quote`, as they wrote them."
  if (answer === '' && options.length < 2) return 'An open question needs at least two options for the person to pick from.'
  return {
    sourceId: '',
    question,
    options,
    recommendation: str(input.recommendation).trim(),
    status: answer === '' ? 'open' : 'decided',
    answer,
    words,
    by: 'claude',
    isConfirmed: false,
    at,
    decidedAt: answer === '' ? '' : at,
  }
}

// A decision that stands as the person's: answered by them, or recorded by
// Claude and confirmed by them.
export const isStanding = (d: Decision): boolean => d.status === 'decided' && (d.by !== 'claude' || d.isConfirmed) && d.movedTo === ''

export const toConfirm = (d: Decision): boolean => d.status === 'decided' && d.by === 'claude' && !d.isConfirmed

// One page of a list, newest first: the page asked for, held inside the pages
// there are, and how many pages there are.
export function pageOf<T>(list: readonly T[], page: number, size: number): { items: T[]; page: number; pages: number } {
  const per = Math.max(1, Math.floor(size))
  const pages = Math.max(1, Math.ceil(list.length / per))
  const at = Math.min(Math.max(0, page), pages - 1)
  return { items: list.slice(at * per, at * per + per), page: at, pages }
}

export const LOG_DECISION_SPEC = {
  name: 'log_decision',
  title: 'Log a decision',
  // Loaded in every session, not behind ToolSearch: a deferred tool is a bare
  // name to the model, and a session asked its decisions in chat instead.
  isDeferred: false,
  description:
    "The session's decision log on the project board: the record of what the person decided; they see it and answer in the board's Decisions tab. Use it every time you ask the person to decide something, blocking or not, as well as asking in chat: post each question with its options (what each does) and your recommendation, and leave out `answer`. It answers with an id (d3): name the id in your chat question. When the person answers in chat, record it with `id`, their `answer` and their exact words as `quote`. A decision they gave without a posted question: log `question`, `answer` and `quote`. Answers given through AskUserQuestion are logged by the board itself: do not log them again. Never log your own choice as the person's.",
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The id of a decision in the log, to record the person\'s answer to it.' },
      question: { type: 'string', description: 'The decision, as a question.' },
      options: {
        type: 'array',
        description: 'The choices, each with what it does.',
        items: { type: 'object', properties: { label: { type: 'string' }, effect: { type: 'string' } }, required: ['label'] },
      },
      recommendation: { type: 'string', description: 'The option you recommend, by its label.' },
      answer: { type: 'string', description: 'What the person decided; leave out to ask them.' },
      quote: { type: 'string', description: "The person's own words that gave the answer." },
    },
  },
} as const

type Searchable = Pick<Decision, 'id' | 'question' | 'answer' | 'words' | 'recommendation' | 'options'>

// The decisions whose question, answer, words or options hold every word of
// the query (any case), in log order; withdrawn ones too, labelled. A query
// that is one id (d12, p3) finds the decision with that id and no other.
export function searchDecisions<T extends Searchable>(log: readonly T[], query: string): T[] {
  const id = /^[dp]\d+$/i.exec(query.trim())?.[0].toLowerCase()
  if (id !== undefined) return log.filter(d => d.id.toLowerCase() === id)
  return log.filter(d => holdsEveryWord([d.question, d.answer, d.words, d.recommendation, ...d.options.flatMap(o => [o.label, o.effect])].join('\n'), query))
}

// Whether a text holds every word of the query, in any case; a query of no
// words holds none. The decision search and the findings search both use it.
export function holdsEveryWord(text: string, query: string): boolean {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter(w => w !== '')
  if (words.length === 0) return false
  const lower = text.toLowerCase()
  return words.every(w => lower.includes(w))
}

// Whether a query is one id: d12, p3.
export const isIdQuery = (query: string): boolean => /^[dp]\d+$/i.test(query.trim())

const STATUS_WORDS: Record<Decision['status'], string> = { open: 'open, waits for the person', decided: 'decided', withdrawn: 'withdrawn, no longer stands' }

const BY_WORDS: Record<Decision['by'], string> = {
  question: "the person's answer to a question",
  claude: 'recorded by Claude',
  person: 'written by the person',
}

// One search result as Claude reads it: what it is, who it is from, where it
// stands. `isFull` (a search by its id) adds its options with what each does,
// and the recommendation: what a short form of it leaves out.
export function decisionResultLine(d: Decision, isFull = false): string {
  const status = d.by === 'claude' && d.status === 'decided' && !d.isConfirmed ? 'decided, not yet confirmed by the person' : STATUS_WORDS[d.status]
  const when = (d.decidedAt !== '' ? d.decidedAt : d.at).slice(0, 10)
  const what = d.status === 'open' ? `${d.question} (options: ${d.options.map(o => o.label).join('; ')})` : d.question !== '' ? `${d.question} → ${d.answer}` : d.answer
  const line = `- ${d.id} [${status}; ${BY_WORDS[d.by]}; ${when}] ${what}${d.words !== '' && d.words !== d.answer ? `. Their words: ${JSON.stringify(d.words)}` : ''}`
  if (!isFull) return line
  const options = d.options.map(o => `  - ${o.label}${o.effect !== '' ? `: ${o.effect}` : ''}`)
  return [line, ...(options.length > 0 ? ['  Options:', ...options] : []), ...(d.recommendation !== '' ? [`  Recommended: ${d.recommendation}`] : [])].join('\n')
}

// One project decision as a search result: which project, pinned or not.
export function projectResultLine(d: ProjectDecision, repo: string): string {
  const status = d.status === 'withdrawn' ? 'withdrawn, no longer stands' : 'decided'
  const what = d.question !== '' ? `${d.question} → ${d.answer}` : d.answer
  return `- ${d.id} [project ${repo}${d.isPinned ? ', pinned' : ''}; ${status}; ${BY_WORDS[d.by]}; ${d.decidedAt.slice(0, 10)}] ${what}${d.words !== '' && d.words !== d.answer ? `. Their words: ${JSON.stringify(d.words)}` : ''}`
}

export const SEARCH_DECISIONS_SPEC = {
  name: 'search_decisions',
  title: 'Search decisions',
  // Loaded in every session: a new tool's first form in a conversation is the
  // one it keeps, and Claude must know it exists before it asks the person.
  isDeferred: false,
  description:
    "Searches this session's decision log on the project board: what the person decided, open questions to them, decisions Claude recorded that they have not confirmed. Before you ask the person to decide something, search for it: they may have decided it already. Every word of the query must appear; a query that is one id (d12) gives that decision in full, with its options and what each does. Each result says its status and who it is from.",
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Words the decision holds, such as "decision log scope", or one id, such as "d12".' } },
    required: ['query'],
  },
} as const
