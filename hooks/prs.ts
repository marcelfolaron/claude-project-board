// Pure rules of the PRs tab: the pull requests this session opened, read from
// the output `gh pr create` printed, and their status as `gh pr view` gives it.
import type { ChecksSummary, PrEntry } from '../types'
import type { RowLike } from './messages'

export const DEFAULT_CODEX_MARKER = '## Codex review'

// What `gh pr view --json` is asked for.
export const PR_VIEW_FIELDS = 'number,title,state,isDraft,reviewDecision,statusCheckRollup,reviews,url'

const PR_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g

export function prUrlsIn(text: string): { url: string; repo: string; number: number }[] {
  return [...text.matchAll(PR_URL)].map(found => ({ url: found[0], repo: found[1] ?? '', number: Number(found[2]) }))
}

export const newPr = (url: string, repo: string, number: number): PrEntry => ({
  url,
  repo,
  number,
  title: '',
  state: '',
  isDraft: false,
  reviewDecision: '',
  checks: { pass: 0, fail: 0, pending: 0 },
  verdict: '',
  checkedAt: '',
  error: '',
  agentId: '',
})

// The PRs a `gh pr create` in these rows printed that the board does not track;
// `agentId` names the subagent whose rows they are ('' for the main conversation).
export function prsFromRows(rows: readonly RowLike[], known: ReadonlySet<string>, agentId = ''): PrEntry[] {
  const found: PrEntry[] = []
  for (const row of rows) {
    if (row.role !== 'assistant') continue
    for (const use of row.toolUses) {
      const command = use.input.command
      if (use.tool !== 'Bash' || use.isError === true || typeof command !== 'string' || !/\bgh\s+pr\s+create\b/.test(command)) continue
      for (const pr of prUrlsIn(use.text ?? '')) {
        if (known.has(pr.url) || found.some(f => f.url === pr.url)) continue
        found.push({ ...newPr(pr.url, pr.repo, pr.number), agentId })
      }
    }
  }
  return found
}

// What the person typed to track a PR: a URL, `owner/repo#12`, or a number
// that `gh` resolves in the session's folder.
export function prTarget(text: string): string | null {
  const typed = text.trim()
  const url = prUrlsIn(typed)[0]
  if (url) return url.url
  const qualified = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(typed)
  if (qualified) return `https://github.com/${qualified[1]}/pull/${qualified[2]}`
  const number = /^#?(\d+)$/.exec(typed)
  return number ? (number[1] ?? null) : null
}

const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])
const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'])

// A check run carries `conclusion` once done (`status` before); a commit status
// carries `state`. Anything not yet passed or failed counts as pending.
export function checksSummary(rollup: unknown): ChecksSummary {
  const summary = { pass: 0, fail: 0, pending: 0 }
  if (!Array.isArray(rollup)) return summary
  for (const item of rollup as Record<string, unknown>[]) {
    const outcome = String(item.conclusion || item.state || '').toUpperCase()
    if (PASSED.has(outcome)) summary.pass += 1
    else if (FAILED.has(outcome)) summary.fail += 1
    else summary.pending += 1
  }
  return summary
}

// The `### ` line of the newest review whose body starts with the marker.
export function verdictOf(reviews: unknown, marker: string): string {
  if (!Array.isArray(reviews)) return ''
  const marked = (reviews as Record<string, unknown>[]).filter(r => typeof r.body === 'string' && r.body.trimStart().startsWith(marker))
  const newest = marked.sort((a, b) => String(a.submittedAt ?? '').localeCompare(String(b.submittedAt ?? ''))).at(-1)
  if (!newest) return ''
  const line = String(newest.body)
    .split('\n')
    .find(l => l.startsWith('### '))
  return line ? line.slice(4).trim() : ''
}

// The entry after a `gh pr view --json` read.
export function applyPrView(entry: PrEntry, json: unknown, marker: string, checkedAt: string): PrEntry {
  const view = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>
  const url = typeof view.url === 'string' ? view.url : entry.url
  const repo = prUrlsIn(url)[0]?.repo ?? entry.repo
  return {
    ...entry,
    url,
    repo,
    number: typeof view.number === 'number' ? view.number : entry.number,
    title: typeof view.title === 'string' ? view.title : entry.title,
    state: typeof view.state === 'string' ? view.state : entry.state,
    isDraft: view.isDraft === true,
    reviewDecision: typeof view.reviewDecision === 'string' ? view.reviewDecision : '',
    checks: checksSummary(view.statusCheckRollup),
    verdict: verdictOf(view.reviews, marker),
    checkedAt,
    error: '',
  }
}

export const isOpenPr = (pr: PrEntry): boolean => pr.state !== 'MERGED' && pr.state !== 'CLOSED'

// The flags of `gh pr merge` that take a value: the word after them is that
// value, never the PR.
const VALUE_FLAGS = new Set(['--match-head-commit', '-R', '--repo', '-b', '--body', '-t', '--subject', '-F', '--body-file', '-A', '--author-email'])
// A shell word: a quoted string whole, else up to the next blank.
const WORD = /"(?:[^"\\]|\\.)*"|'[^']*'|[^\s;&|()]+|[;&|()]/g

// The PRs a Bash command merges with `gh pr merge`, as `gh pr view` takes
// them (a URL, or a bare number that `gh` resolves in the session's folder),
// and whether some merge names its PR by a shell variable or not at all (then
// nothing here says which PR it is). Null when the command has no
// `gh pr merge`. It reads the words, not what ran: a quoted or heredoc copy of
// the command counts too, so a caller checks what `gh` says afterwards.
export function mergeTargets(command: string): { targets: string[]; isUnresolved: boolean } | null {
  const words = command.match(WORD) ?? []
  const targets: string[] = []
  let isUnresolved = false
  let isFound = false
  for (let at = 0; at + 2 < words.length; at += 1) {
    if (words[at] !== 'gh' || words[at + 1] !== 'pr' || words[at + 2] !== 'merge') continue
    isFound = true
    let target: string | null = null
    let repo = ''
    for (let next = at + 3; next < words.length; next += 1) {
      const word = words[next] ?? ''
      if (/^[;&|()]$/.test(word)) break
      const flag = /^(-[^=]+)=(.*)$/.exec(word)
      if (flag) {
        if (flag[1] === '-R' || flag[1] === '--repo') repo = flag[2] ?? ''
        continue
      }
      if (VALUE_FLAGS.has(word)) {
        if (word === '-R' || word === '--repo') repo = words[next + 1] ?? ''
        next += 1
        continue
      }
      if (word.startsWith('-')) continue
      if (target === null) target = word.replace(/^["']|["']$/g, '')
    }
    const literal = target === null ? null : literalPr(target, repo.replace(/^["']|["']$/g, ''))
    if (literal === null) isUnresolved = true
    else if (!targets.includes(literal)) targets.push(literal)
  }
  return isFound ? { targets, isUnresolved } : null
}

// A PR named in the words of a command: a URL, `owner/repo#12`, or a number
// (with the `--repo` given, as a URL). Null for anything else, such as `$n`.
function literalPr(target: string, repo: string): string | null {
  const url = prUrlsIn(target)[0]
  if (url && url.url === target) return url.url
  const qualified = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(target)
  if (qualified) return `https://github.com/${qualified[1]}/pull/${qualified[2]}`
  const number = /^#?(\d+)$/.exec(target)?.[1]
  if (number === undefined) return null
  return /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}/pull/${number}` : number
}

// What `gh pr view` is asked for to tell whether a merge just landed.
export const MERGE_VIEW_FIELDS = 'number,title,state,mergedAt,url'

// The PR as read after a command, when it was merged since `startedAt` (ms):
// `mergedAt` is whole seconds, so the start counts from its whole second.
export function mergedSince(json: unknown, startedAt: number): { url: string; number: number; title: string } | null {
  const view = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>
  if (view.state !== 'MERGED' || typeof view.mergedAt !== 'string' || typeof view.url !== 'string' || typeof view.number !== 'number') return null
  const mergedAt = Date.parse(view.mergedAt)
  if (Number.isNaN(mergedAt) || mergedAt < Math.floor(startedAt / 1000) * 1000) return null
  return { url: view.url, number: view.number, title: typeof view.title === 'string' ? view.title : '' }
}
