# project-board

A Claude Code mod that adds a **Board** pane beside the transcript. In it you see and edit every task
of the session, keep a project definition for the session that Claude reads, and follow the session's
messages with other sessions, its pull requests, the bugs it found and the decisions you made.

Everything on the board is per session: each session has its own board.

![The Tasks tab: in progress, pending and done tasks of the session](docs/screenshots/tasks.png)

## Prerequisites

| What | Why the board needs it | How to set or check it | Without it |
| --- | --- | --- | --- |
| Claude Code with mods (plugins with a hooks module) | The board is a mod | Loads on Claude Code 2.1.332 and later (checked with the 2.1.332 binary itself). The project decision log needs 2.1.333 or later (a versioned store); on 2.1.332 the pane says so. The mods API is early access and can change between releases. | The plugin does not load. |
| **The task tools turned on** | The Tasks tab shows and edits the session's tasks through the engine's own `TaskCreate` and `TaskUpdate` | In `~/.claude/settings.json`: `"env": { "CLAUDE_CODE_ENABLE_TODO_TOOLS": "1" }`, set before the session starts. Claude Code leaves the task tools out on Opus 4.8, Sonnet 5, Fable 5 and newer models unless this is set (Claude Code changelog). | Claude makes no tasks, the Tasks tab stays empty, and "Add" shows the engine's refusal at the top of the pane. |
| The fullscreen terminal interface | The pane docks as a sidebar at the right of the transcript | In `~/.claude/settings.json`: `"tui": "fullscreen"`. The terminal must be 110 columns or wider for the pane to dock. | The pane shows above the prompt instead of beside the transcript. |
| GitHub CLI `gh`, logged in | The PRs tab reads each PR's status with `gh pr view` | `gh auth status`. `gh` runs in the session's folder, so a bare PR number names a PR of that folder's repository. | Each PR shows "⚠ last read failed"; its detail view gives the reason. |
| Sessions that can message each other | The Messages tab | Sessions on this machine reach each other. A session started with `--restricted` (or `CLAUDE_CODE_RESTRICTED=1`) opens no messaging socket, so no other session can message it. Cloud sessions and sessions on another computer are reachable only with Remote Control on. | The Messages tab has nothing to show. |

Optional, for the PRs tab: a code review bot whose reviews start with a fixed line (default
`## Codex review`, see Options). The tab shows the `### ` line of the newest such review.

The board calls the engine's `TaskCreate`, `TaskUpdate` and `ListAgents` tools itself. The Claude Code
docs for `$.tool.call` say that where the `cc-plugin-sec-default` policy plugin is seated, a
person's mod is refused "until that call is allowed". On the machine the board was built on, with
that policy plugin seated, these calls went through with no permission rule added. If they are
refused on yours, the pane shows "refused" and the reason at the top.

## Install

In a Claude Code session, at the user scope:

```
/plugin install project-board --marketplace marcelfolaron/claude-project-board
```

Or from a shell:

```sh
claude plugin marketplace add marcelfolaron/claude-project-board
claude plugin install project-board@project-board
```

A running session loads it after `/reload-plugins`; a new session loads it at start. Then type
`/board`.

### Settings

Add two settings to `~/.claude/settings.json` (with `CLAUDE_CONFIG_DIR` set, to the `settings.json` in
that folder; with several accounts, to each account's). Merge them into what is there. Claude Code reads
them when a session starts, so restart a running session after the change.

```json
{
  "env": { "CLAUDE_CODE_ENABLE_TODO_TOOLS": "1" },
  "tui": "fullscreen"
}
```

- `CLAUDE_CODE_ENABLE_TODO_TOOLS`: Claude Code 2.1.233 and later leaves the task tools out on Opus 4.8,
  Sonnet 5, Fable 5 and newer models unless it is set. Without them Claude makes no tasks and the Tasks
  tab stays empty. The board sees it: when the model has no `TaskCreate`, the Tasks tab says so, and its
  **Turn on** button adds the variable to the session's `settings.json` (it changes only that key, and
  writes nothing to a file that is not plain JSON). Claude Code 2.1.337 and later load the tools within
  seconds; 2.1.332 at its next start. A task the pane, a bug or the board CLI adds meanwhile is refused
  with that reason.
- `tui`: the pane docks beside the transcript only in the fullscreen interface.

To run your own changes, install from a local clone instead: `claude plugin marketplace add
<path to the clone>`. The plugin's source is `./`, so sessions then read that folder itself, not a
copy: a change there reaches a session at its next `/reload-plugins` or start, with no reinstall.

## Use

- `/board` opens the pane at any width. At session start it opens by itself when the terminal is 144
  columns or wider (110 once you opened it before): Claude Code places a pane a plugin opens on its
  own only from that width.
- `/reload-plugins` closes every plugin's pane. If you had the board open, it opens again at the next
  message you send (an open that answers your prompt is placed at any width); `/board` brings it back
  at once. Close it by hand and it stays closed.
- Tab and the arrow keys move between the controls. Enter presses a button or saves a field. Esc goes
  back to the prompt.

## The tabs

- **Tasks.** Every task of the session, not only the few rows the engine shows above the prompt. Tasks
  in progress come first, then pending tasks in your order; done tasks fold under a count. Select a
  task to edit its title, description and status, to move it (Top, Up, Down) or to delete it. Type in
  "Add" to make a task. The board changes tasks only through the engine's `TaskCreate` and
  `TaskUpdate`, so the engine's own list stays correct. Only you delete tasks, here: Claude's
  `TaskUpdate` to `deleted` (main conversation or subagent) is refused before it runs, with the
  instruction to mark the task completed when its work is done and to keep it open when work is left.
  While a goal is open, each task names its goal at the start of its title (`[g2] Build the gate`,
  or `[no-goal]`): see Goal tags. The line under "Add" counts the open tasks of the primary goal,
  of the secondary goal, of other goals, under `[no-goal]` and with no tag. A task you add here with
  no tag gets the primary goal's.
- **Project.** Name, background and goals of the session, and its plan. When you save the name, the
  board also renames the session (`/rename`). The plan shows under the goals as markdown: the file
  Claude wrote in plan mode, found by itself, or a markdown file you link. "Edit" opens it in a
  field; "save" writes the file, unless it changed on disk since you opened it (then nothing is
  written and your text stays in the field).
  Each goal's row shows its id, whether it is the primary or the secondary goal, how many of its
  tasks are open, and "by Claude" for a goal Claude added. A goal's page lists the tasks filed under it.

  ![The Project tab: name, background and goals](docs/screenshots/project.png)

- **Messages.** Messages between this session and other sessions: whom this session waits on (a
  session it wrote to that has not answered since), the inbox, and what it sent. Mark a message
  handled, reply, write to a session that ListAgents lists, or press "Ask Claude to handle": that
  sends your own prompt, which names the sender and the time but holds none of the other session's
  words. The board reads messages from the conversation's own rows at each turn start and when the tab
  opens; it never holds or takes a delivery. Messages from before the board first ran are logged as
  handled.
- **PRs.** The pull requests this session opened (the URL a `gh pr create` printed, in the main
  conversation or in one of its subagents, marked with the subagent) and any you add by URL,
  `owner/repo#12` or number. Each shows its state, draft, checks (passed, failed, pending), review
  decision and the review bot's verdict line.

  ![The PRs tab with no open PR yet](docs/screenshots/prs.png)

- **Bugs.** Findings noted for later. Claude notes them with its `note_finding` tool without stopping
  its work; you add them by hand. Edit one, make it a task, or dismiss it. Claude closes one with
  its `close_finding` tool, as fixed (with the PR or commit) or as not a bug (with the reason); a
  finding made a task closes as fixed when its task is completed. A close shows in the closed list
  with who closed it and why, a toast tells you, and Reopen puts it back.

  ![The Bugs tab with one open finding Claude noted](docs/screenshots/bugs.png)

- **Subagents.** The agents this session spawned: running ones first, finished ones folded and
  paged. Each shows its description, type, model, effort, status, tokens and the PRs it opened; the
  detail shows its goal (the prompt it got) and its report, and a running one takes a message from
  you. The board reads each subagent's own conversation until it stops, in the background.
- **Decisions.** The session's decision log, the record of what you decided. Your answers to Claude's
  questions (AskUserQuestion) are logged by themselves. Claude logs a decision you gave in plain words
  with its `log_decision` tool, quoting you; it stays "to confirm" until you confirm it. Claude can
  also post a question that does not block its work: you pick an option, with words of your own if you
  like. Write a decision in yourself with "Add". The decided list shows one page at a time, as many
  as fit the pane.

  Below the session's log is the **project log**: one per repository (worktrees share it), shared by
  every session of it. "→ Project log" moves a decision you made or confirmed there; "Add" writes one
  in. Pin a project decision and Claude gets it in every session of the project, at each one's next
  turn, and again after a compaction; unpinning or withdrawing it reaches them the same way. Other
  project decisions reach Claude only through `search_decisions`. The log lives in the plugin's
  store under `~/.claude/plugins/store/`, shared by every account that shares `plugins`.

  ![The Decisions tab: decisions Claude recorded, waiting for a confirm, and a decided one](docs/screenshots/decisions.png)


## Idle nudge

The board knows a session is idle from its turns: a turn's start makes it busy, its end makes it
idle, and so does a new start of the session's process (a launch, a `--resume`, a quota-rotate
switch), which waits at the prompt. `/reload-plugins` keeps what the board knew, so a reload in the
middle of a turn stays busy. A turn that waits on you (a permission prompt, a question) is busy.
(`session.state` would say more, but Claude Code 2.1.332 refuses to load a module that hooks it.)
Works on 2.1.332 and later.

When a session has been idle for `idle_nudge_minutes`, no subagent is at work (starting,
running, or held on its own background work; a teammate parked between turns does not count) and
tasks are still open, the board sends it one prompt: the open tasks, and
to go on with them, starting background agents for work that can run on its own. A task that waits
on you is left; if every open task waits on you or on something outside the session, Claude says so
and stops. With a primary and a secondary goal open (see Goal tags), the prompt names the order:
the primary goal's tasks first, the secondary goal's while every open primary task waits, and back
to the primary as soon as one of its tasks can go on. The board nudges once for each set of open tasks: a session that stays blocked is not
asked again until a task changes. The prompt is the board's, not your words.

**After a restart.** A quota switch, or any restart, ends the subagents the process ran. At the new
start the board compares the subagents it saw at work with the ones the new process lists at work.
It tells Claude which are gone (their work may be unfinished: check it and start them again), marks
them ended in the Subagents tab, and forgets which open tasks it already nudged for. After a
rate-limit switch that note goes with the switch's "continue" prompt; after a switch with no prompt,
the nudge comes `idle_nudge_minutes` after the restart.

## Task list upkeep

Claude is asked to keep the task list current: mark a task completed with `TaskUpdate` when its work
is done, keep it open while work is left, and never delete one. When it marks a task completed it
cuts the description to one line (what was done, and the PR or commit): Claude Code sends every
task with its description again in each task reminder, the completed ones too. The idle nudge and
the board's first note to each session say so. Claude's deletes are refused (see Tasks).

**After a merge.** When a command of the main conversation runs `gh pr merge` with a PR number, URL
or `owner/repo#12` (`-R`/`--repo` included), the board reads each named PR with `gh pr view` after
the command. When `gh` says the PR was merged after the command started, the command's result comes
back to Claude with a note: the open tasks that name the PR (`#12` or `/pull/12` in the title or
description), or else the tasks in progress, and the rule above. A merge named by a shell variable
(`gh pr merge "$n"`) makes the board read the open PRs it tracks instead, and a tracked PR that the
PRs tab reads as merged (also one merged on GitHub) gets a note at the next model request. That
note lists only the tasks that name a merged PR: such a read can find old merges (the first read
after an update finds every tracked PR merged since the last one).
No note comes for a PR merged before the command (a command that only quotes `gh pr merge`), a
`--auto` merge that has not landed, a subagent's merge, or when no task is open to name.

## Goal tags

While at least one goal is open, every task belongs to a goal, and the board holds Claude to it. A
task names its goal at the start of its title: `[g2] Build the gate`. The ids are on the Project tab.

- **Primary and secondary goal:** the first goal not done is the primary goal, and the next goal not
  done is the secondary goal. Claude works on the primary. When every open task of the primary waits
  on you or on something outside the session (a decision, CI, a review, a deploy, a subagent), it
  works on the secondary's tasks, and goes back to the primary as soon as one of its tasks can go on.
  Order the goals on the Project tab to choose both. With one goal open there is no secondary.

- **New tasks:** Claude's `TaskCreate` (main conversation or subagent) with no tag, with a tag that
  is no goal of the board, or under a goal that is done is refused before it runs. The refusal lists
  the open goals and tells Claude to pick the tag itself, not to ask you.
- **`[no-goal]`:** the tag for work that belongs to no goal: something you asked for directly, or
  upkeep the session owes (a timed check, a deploy check, a review another session asked for). It is
  not for work Claude noticed; that is a finding.
- **Starting a task:** Claude's `TaskUpdate` to in progress is refused unless the task is under the
  primary goal, the secondary goal or `[no-goal]`. The start of a secondary task comes back with a
  one-line reminder to go back to the primary as soon as one of its tasks can go on. A task of a
  later goal waits until you tick the goals before it or move its goal up to one of the first two
  open goals. A task with no tag (one from before the goals) must get its tag first; the
  definition lists those tasks.
- **Renaming:** Claude cannot rename an open task to a title with no tag.
- **Always allowed:** marking any task completed, and everything you do in the pane. A task you add
  in the pane with no tag gets the primary goal's; a finding you make a task gets `[no-goal]`.
- **Goals from Claude:** with its `add_goal` tool Claude adds a goal at the end of the list, marked
  "by Claude". It cannot tick, move, edit or delete a goal, so the tasks of a goal it adds start only
  once it is the primary or the secondary goal: when the goals before it are done or you move it up.
- **Off:** with no goal, or every goal ticked, nothing is refused.

The board checks the tag, not the fit: see Known limits.

## What Claude gets

The board reaches Claude as notes it adds to the conversation (`$.session.append`), shown to
Claude as "Note from the project-board plugin, not from the user"; the merge note comes with the
command's result, and the delete refusal as the tool's error.

- **The definition:** the name, background, goals, plan file and task order you set, your standing decisions,
  and, under a separate label, what the board tracked from the conversation (whom the session waits
  on, open findings, open or unconfirmed decisions). It is sent at the first turn after you set
  something on the Project tab, and again at the next turn when a compaction removed it. While a goal
  is open, it is also sent again once when the goal rules changed since it was last sent (0.7.0
  changed them), so a session that reloads the board is told the new rules at its next turn.
  It is kept to about 7,000 characters (1,500 to 2,000 tokens), because it is sent again after
  every compaction (0.10.0 sent a median of 18,000 characters and up to 43,000 on the boards of
  2026-12). What must hold at every turn is always told in full, also when it alone is larger: the
  name, background, goals and their rules, plan, task order, pinned project decisions, what waits on
  you (open questions, decisions Claude recorded that you have not confirmed, sends with no answer)
  and the high findings. The newest decisions and the other open findings fill what is left; the
  rest is counted, with the search that gives each one:
  - **Decisions:** the `decisions_in_full` decisions you decided last (3 by default) are always told:
    in full while they fit, else in short. The earlier ones go in short while they fit: id, date,
    the first 100 characters of the question, the answer (up to 120) and your words (up to 160).
    Claude is told how many the log holds, and to search it (`search_decisions`) before it asks you
    to decide something or acts where you may have decided; a query that is one id, `d12`, gives
    that decision in full, with its options and what each does. So the definition stays the same
    size as the log grows. A question to you is cut at 200 characters, with all its options.
  - **Findings:** the high ones in full, with their place; the others newest first, by id, severity
    and the first 90 characters of the title, while they fit; the rest counted by severity.
    `search_findings` gives them by words, or one in full by its id.
  - **Waiting on a reply:** a send with no answer is told for 24 hours, by its first 160 characters.
    The Messages tab keeps it until you stop waiting.
  - **Primary and secondary goal:** the first goal not done, and the next one. Claude is told to
    work on the primary until it is done or you move it, to add, split and reorder its tasks as the
    work needs, to work on the secondary's tasks while every open task of the primary waits and to
    go back to the primary as soon as one can go on, and not to start other work unless you tell it
    to (a request from another session, a follow-up to a side question, something it noticed): it
    answers in one reply, notes the work as a finding and goes on. Order the goals on the Project
    tab to choose the two. The board cannot hold back a message
    from another session (no hook of it sits on a delivery), so this is a rule Claude is given, not
    a gate. The goals go with their ids, and with the rule of the goal tags and the open tasks
    that carry no tag yet (see Goal tags): that part the board does hold Claude to.
- **Change notes:** what you change in the pane goes as one note, 3 s after your last change: a new
  task, a description with its full text, a new background, a reply you sent, a PR you added, a
  decision you made, an edit of the plan (Claude is told to read the plan again). A decision you
  make goes with your answer and your words whole and its question cut at 200 characters (the
  question was 96% of these notes); Claude reads the rest with `search_decisions`. A confirm or a
  withdraw goes in short.
- **Lost subagents:** after the session's process starts again, the subagents that were at work and
  are gone (see Idle nudge).
- **When:** a note waits for the session's next model request. In an idle session it goes with your
  next message; it does not show as a message in the transcript. A decision you make, confirm,
  reopen, withdraw or write in the Decisions tab goes at once. For one you make, reopen, withdraw
  or write, an idle session starts a turn to read it (one turn for a quick run of presses); a
  running turn reads it at its next step. A confirm starts no turn: Claude recorded that answer
  from your own words and acts on it already, and a turn reads the session's whole context.
- **Six tools:** `add_goal` (a goal at the end of your goals; see Goal tags), `note_finding` (a bug for later), `close_finding` (a bug fixed, or not a bug, with
  the reason), `search_findings` (the bugs by words, or one in full by its id; deferred, so it costs
  nothing until Claude loads it), `log_decision` (a decision you gave, or a
  question for you) and `search_decisions` (looks up the session's and the project's decision logs
  before Claude asks you something; every result says its status, who it is from and, for a project
  decision, whether it is pinned). Claude Code lists them as `mcp__project-board__note_finding` and
  `mcp__project-board__log_decision`. At its first turn with the board, each session gets one note
  that says what they are for and how to load them: Claude Code keeps the form a tool first had in a
  conversation (a bare name behind ToolSearch) until a compaction or a new conversation.

Subagents do not get the definition; only the main conversation does.

## Board CLI

`cli/board` reads the boards and tasks of every session on this computer, for an agent or a person
outside the sessions, such as a coordinator agent. It changes a board only by asking the board in that
session, and only where the option `coordinator_changes` is on. It needs Node 22.18 or later.

Run it from the plugin's folder: your clone, or
`~/.claude/plugins/marketplaces/project-board/cli/board` after an install from GitHub. It is not in
`bin/`, so sessions do not get it as a command.

| Command | What it gives |
| --- | --- |
| `board sessions [--all]` | The running sessions: id, name, account, folder, status (such as idle or busy), Claude Code version, the primary and secondary goal, task counts and blocker counts. `--all` adds every board kept on this computer that holds something. |
| `board get <session>` | One session's board file, its tasks in board order (each with its goal tag, the goal's role now, owner and file time) and its blockers. |
| `board blockers [<session>]` | Open questions to you, decisions Claude recorded that you have not confirmed, messages to other sessions with no answer, bugs not closed. Without a session: each running session that has one. |
| `board timings [<session>]` | Where the option `timings` is on: each board's sums since it started, per label (a hook, a poll, a file write, a kind of note to Claude): runs, total and longest ms, total and largest size. Newest first. |
| `board changes --since <time> [<session>]` | What changed after the time (an ISO time, or an age: `30m`, `2h`, `1d`): tasks by their file time, decisions, bugs and messages by their own times, and the goals as they are now when the board changed. `misses` says what it cannot see. |

`<session>` is a session id, a unique id prefix of 4 or more characters, or a session's name (the
board's name or the session title). A name or prefix that fits more than one session is an error that
lists them: the CLI never picks one.

### Changes

| Command | What the board does |
| --- | --- |
| `board goal add <session> <text> [--top]` | Adds a goal at the end, or first with `--top`. A goal the board already has is refused. |
| `board goal edit <session> <goal> <text>` | Changes a goal's words. |
| `board goal move <session> <goal> top\|up\|down` | Moves a goal; the first two goals not done are the primary and the secondary goal. |
| `board goal done\|undone\|delete <session> <goal>` | Ticks, unticks or deletes a goal. |
| `board task add <session> <subject> [--goal gN\|no-goal] [--description D] [--status S] [--owner O]` | Adds a task through `TaskCreate`, under the goal named; with no goal named, under the primary goal, as the pane does. |
| `board task edit <session> <task> [--subject S] [--goal G] [--description D] [--status S] [--owner O]` | Changes a task through `TaskUpdate`. A new subject keeps the task's goal tag; `--goal` changes it. |
| `board task delete <session> <task>` | Deletes a task. |
| `board task transfer --from <session> --task <task> --to <session> [--goal G]` | Adds the task to the target session (its description says where it came from), then marks it completed in the source session with a note that says where it went. The source is changed only after the target added the task. |
| `board message <session> <text>` | An instruction from the coordinator: Claude gets it at once; an idle session starts a turn for it. |
| `board receipt <session> <request-id>` | A request's receipt, or that it still waits. |

How a change goes:

1. The CLI writes a request file for the session, and waits for the receipt (15 s, or `--wait <seconds>`).
2. The board in that session reads its requests every 3 s, applies each one as the pane would, and writes
   a receipt: `applied` with what changed (the new goals and their revision, the task), or `refused` or
   `failed` with the reason.
3. Claude is told under its own header: "Project board change by the coordinator (an agent the person
   lets manage the boards through the board CLI; not the person)". The turn a message starts is the
   plugin's, and says that it is not your go for a merge, deploy, spend or delete.

- `--request-id <id>`: the same id never runs twice; the CLI gives the receipt it has. A transfer run
  again with its id goes on where it stopped.
- `--if-goals <revision>` on a goal change: refused when the goals changed since `get` gave that revision.
- A session that does not run applies the request when it starts. A board older than 0.9.0 applies it
  after `/reload-plugins`. Until then the CLI answers `queued` and says why.
- The board's own task calls pass its start rule and its delete guard, as the pane's do: those hold
  Claude's calls only.
- Rails, not locks: the CLI refuses a change to the session whose shell runs it (`CLAUDE_CODE_SESSION_ID`),
  and refuses changes from a Claude Code shell (`CLAUDECODE`) unless `PROJECT_BOARD_COORDINATOR=1` says
  that session is the coordinator. Anyone with a shell as you can write the request files.

Output is JSON on stdout: `"ok": true` with the result, or `"ok": false` with `error` or the request's
`status`. The exit code is 0 for done, 1 for an error or a refusal (such as no session or more than one),
2 for a usage error (with `usage`), or 3 for a change sent but not applied yet (`queued`).

What it reads:

- The config folders: `$CLAUDE_CONFIG_DIR`, `~/.claude` and each account folder under
  `~/.claude-accounts` (quota-rotate's layout), or the colon-separated list in
  `PROJECT_BOARD_CONFIG_DIRS`. A folder reached through a link counts once.
- Board files and tasks, as under Files.
- Whether a session runs: Claude Code's record of each running process
  (`<config folder>/sessions/<pid>.json`), and whether that process is alive. That record is not a
  documented interface. If a Claude Code release changes it, sessions show as not running, and
  `--all` still lists their boards.

A board file that is not JSON shows as `unreadable`. The board writes its file in place, so the CLI can
meet half a file: run the command again.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `codex_marker` | `## Codex review` | The PRs tab shows the `### ` line of the newest review whose text starts with this. |
| `idle_nudge_minutes` | `10` | How long a session sits idle with open tasks before the board tells it to go on. `0` turns it off. |
| `coordinator_changes` | `false` | On: the board applies the board CLI's change requests, on every session's board. Off: it refuses them by receipt. Reading with the CLI works either way. |
| `decisions_in_full` | `3` | How many of the decisions you decided last the definition always tells Claude: in full while they fit in its size, else in short. The earlier ones go in short while they fit; the rest are counted and read with `search_decisions`. `0` tells none in full. |
| `timings` | `false` | On: once a minute the board writes how often its hooks and polls ran, how long they took and how big its notes to Claude and its board file were, to `timings/<session id>.json` (`board timings` prints them). Only fixed labels, counts, milliseconds and sizes: no text of the board or the conversation. |

## Files

- Tasks: `<CLAUDE_CONFIG_DIR>/tasks/<session id>/<id>.json`, the engine's files; the board only reads
  them.
- Board: `<CLAUDE_CONFIG_DIR>/plugins/data/project-board/<session id>.json`, one file per session: the
  definition, messages, PRs, findings and the decision log. A resumed session, also under another
  account that shares `plugins`, gets the same board. A session moved to the background gets a new
  session id and so a new board.
- Board CLI: beside the board files, `requests/<session id>/` (the CLI's requests, waiting),
  `receipts/<session id>/` (the board's answers, kept, so a request id never runs twice) and
  `presence/<session id>.json` (the board's version and whether it takes changes, written every minute).
- Timings (option `timings`): `timings/<session id>.json`, one file per session, written whole every
  minute, so it keeps its size.

## Limits

Fixed values in the code (`hooks/register.tsx`, `hooks/messages.ts`); change them there.

| Limit | Value |
| --- | --- |
| Wait before pane changes go to Claude | 3 s after the last change |
| Task folder read | every 5 s while the pane is open |
| Done tasks shown | all, folded under a count |
| Message text kept | the first 500 characters; the whole message stays in the conversation |
| PR status read | every 3 min while the PRs tab shows, when the tab opens, and on Refresh; merged and closed PRs are not read again |
| Decision log | one per session; the log is the record; the decided list is paged to what fits the pane |
| Size of the definition | about 7,000 characters (the 0.11.0 target of 1,500 to 2,000 tokens); what must hold is told past it |
| Decisions always told | the 3 decided last (option `decisions_in_full`), in full while they fit |
| A decision in short | the first 100 characters of its question, 120 of its answer, 160 of your words |
| A question to you, in the definition | the first 200 characters, with all its options |
| A decided question, in its change note | the first 200 characters; the answer and your words whole |
| An open finding that is not high | its id, severity and the first 90 characters of its title, while there is room; else counted |
| A send with no answer, told to Claude | for 24 hours, by its first 160 characters; the Messages tab keeps it |
| Project log | one per repository; only pinned decisions go to Claude, the rest through search |
| Idle nudge | after 10 minutes idle with open tasks (option `idle_nudge_minutes`), once per set of open tasks |
| Board CLI requests read | every 3 s while the board runs |
| Board presence file | written at start and every minute; the CLI takes one older than 3 min as stale |
| Board CLI wait for a receipt | 15 s by default (`--wait`) |
| Merge check | one `gh pr view` per PR a main-conversation `gh pr merge` names, after the command; a merge named by a variable reads the tracked open PRs in the background |

## Known limits

- A session that ran an earlier board keeps the larger definition it was sent until its next
  compaction or start: the update does not send it again (that would add one more definition to
  each session).
- What the definition does not list, Claude reads only when it searches for it: a decision or a
  finding it does not look up is one it does not see.
- The timings are the board's own work as its module sees it (its calls to the engine included),
  not the time Claude Code takes to process the notes.
- Board CLI: Reply on a coordinator's message in the Messages tab does not reach the coordinator.
  `changes` sees only what carries a time (see its `misses`). A moved task is marked completed in its
  source session, so a bug made into that task closes there as fixed. One session open in two
  processes at once (resumed twice) can apply a request twice.

- With the `cc-plugin-sec-default` policy plugin, a person's mod gets no prompt or compaction hooks.
  So the board checks for a removed definition at the start of each turn only. If a compaction happens
  in the middle of a long turn, Claude does not have the definition again until the next turn starts.
- The engine's own short task list above the prompt does not change; the pane is a second view.
- Goal tags: the board checks that a task carries a tag, not that the task serves the goal it
  names. It lets Claude start a secondary task at any time: whether every open primary task waits is
  Claude's judgment, which the board does not check. Work Claude does without making a task is not held. `[no-goal]` tasks start freely, so
  the count of them on the Tasks tab is where side work shows.
- A merge that a script file runs (`bash merge.sh`), one named by a variable for a PR the board
  does not track, and one run in the background (the command returns before it lands) get no merge
  note; the idle nudge still lists the open tasks. A merge on GitHub is
  seen only for a tracked PR, while the PRs tab shows.
- A bare PR number is read in the session's folder: a `cd` to another repository earlier in the same
  command is not followed (give `-R owner/repo`, or the URL).
- ListAgents lists only the sessions of the account the session runs under.
- What Claude saw when it happened (whom the session waits on, open findings, the decision log) goes
  to Claude with the definition only after the rows the board read are gone, as after a compaction.
- Questions answered before the session's last compaction are no longer in the conversation, so the
  decision log cannot take them in. The same holds for PRs opened before it, and for the goal and
  report of a subagent whose Agent call it took.
- The engine lists an agent only until a while after it ends; the board keeps its own record. An
  agent that left the list while it looked live shows as "ended".

## Develop

The installed copy reads this folder, so work happens in a git worktree that only one session loads:

```sh
git worktree add -b <branch> ~/Source/project-board-wt/<name> main
claude --plugin-dir ~/Source/project-board-wt/<name>      # or link it into a session's mods folder
```

Do not run `/reload-plugins` in that session while the installed copy is also enabled: both have the
same name. Before each commit, all three must exit 0:

```sh
tsc -p <folder>                      # once the engine has written .claude-plugin/types/
claude plugin validate <folder>
claude plugin test <folder>
```

To release: raise `version` in `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`,
fast-forward `main` to the branch, tag `v<version>`, then run `/reload-plugins` in each session. A
stored `$.state` value changes its `shape` tag whenever its form changes, so a value an earlier load
stored is declined, never read in the new form.

The engine writes the API types into `.claude-plugin/types/` when it loads the mod (git ignores them).
