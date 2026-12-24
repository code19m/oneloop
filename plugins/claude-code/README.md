# oneloop plugin for Claude Code

Run a project with a team of agents, and keep the decisions yours.
[oneloop](https://github.com/code19m/oneloop) is the board. One **Captain**
session keeps the board, orders the work and ships it. **Mates**, one session
per task, plan, build and review. You approve the plan and the result.

[The Claude Code plugin](https://code19m.github.io/oneloop/mcp.html#the-claude-code-plugin)
in oneloop's documentation shows how to install and use it. The rest of this
page is for people who change the plugin.

## Who does what

| | Owns | Never |
| --- | --- | --- |
| **You** | What is wanted, the approval of each plan and result, product decisions | |
| **Captain** | Order and priorities, the board, starting mates, merges, releases, decisions across tasks | Builds, reviews a mate's pull request again, repeats a mate's question |
| **Mate** | One task to its outcome: what to build (with you), how, the code, tests, review, proof | Merges, edits other tasks |
| **Subagent** | One short job for the Captain or a mate: a check, a review, a part of a build | Talks to you, writes to the board |

## Folders

```text
.claude-plugin/        plugin.json: the plugin's name, version and links
skills/captain/        the Captain's rules
skills/mate/           the mate's rules; templates/: plan.html, report.html
skills/report/         the period report's steps; template.html: its slides
skills/sight/          Sight's steps; sight.html: the drawing; page.html: keeps it live
kit/pages.md           how to write a page: for the reader, visuals, screens
kit/page.css           the styles of plans and reports
kit/visuals.html       each visual, with its markup (mock/: its sample screens)
scripts/project.sh     prints your project's rules for a role
scripts/restore.sh     brings a session's role back after compaction (hooks/hooks.json)
```

`scripts/tests/claude-plugin.test.mjs` in oneloop's repository tests the
scripts and Sight's server, and `e2e/journeys/claude-plugin.spec.mjs` tests
Sight's page in a browser. To try a change in Claude Code, run
`claude --plugin-dir plugins/claude-code` from the repository root.

## Why it is built this way

- **Every question has one asker.** A mate talks with you about its own task;
  the Captain brings only what no single mate can.
- **Every change goes to a session, however small.** A subagent can't start its
  own reviewers, so only a session can hand over a reviewed pull request. The
  Captain ships it on that proof and doesn't check it twice.
- **Agents log turning points, not steps**: about ten events on a planned task.
  Its Activity then reads in seconds and still shows where the time went. The
  card's moves and blocks count by themselves.
- **Only you start a Captain**, so no agent can turn itself into one.
- **A comment on the board counts as yours only if it didn't come through
  Claude Code**, because agents write under your account.
- **You connect Claude to oneloop, not the plugin.** Everyone runs their own
  oneloop, so the plugin has no address to give. If it named a connector without
  one, claude.ai couldn't match it to yours and would keep asking you to finish
  the setup. A project on another server names it in its `.mcp.json`.
- **Links start with the address that `get_identity` returns**, so they always
  lead to the oneloop that the session is connected to.
- **The watch is a `/loop`**, because reading oneloop needs its MCP tools, which
  shell monitors can't call.
- **The Captain writes Sight's cards, not a program.** Only it knows what really
  needs you. The page just draws its data file, so an update costs one edited
  line.
- **After compaction the hook prints a pointer, not the rules**: hook output over
  10,000 characters is cut.
- **A plan or a report is one file with everything inside**, because oneloop
  shows it without a network. An older oneloop also blocks its scripts, so
  agents look for them in the description of the upload tool first.
- **Agents follow the rules; the plugin doesn't enforce them.** Hard guards
  belong in a project's own checks.

## License

MIT, like oneloop. The icons in `skills/sight/page.html` are from
[Tabler Icons](https://github.com/tabler/tabler-icons), also MIT; see
[tabler-icons-LICENSE.txt](skills/sight/tabler-icons-LICENSE.txt).
