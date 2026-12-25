---
description: Open Sight, a live page of all the Captain's work, with what needs the user first. Use it in the Captain session, when the user asks for the high-level view of what is going on, or when Sight is not open.
---

Sight is a page beside the chat with the work you track: tasks, mates, subagents, gates, deploys, and work with no task yet. The page redraws itself whenever its data file, `sight.jsonl`, changes, so you write only that file. Change nothing on the board. Leave out the user's own jobs off the board, and Planning tasks nobody works on: the board shows those.

If your scratchpad already has `sight/sight.jsonl`, keep it: correct only the lines that are no longer true (in a resumed session, check the board first, step 2), run step 5 if the server has ended, and do step 6. Otherwise open Sight:

1. **Start from what you know**: your tasks, plans and PRs, your mates and what each is doing, your subagents, gates and deploys, teammates' tasks you wait on, and what the user already told you.
2. **Check it against the board yourself**, with no subagent, in two calls at the same time:
   - `search_tasks` for the user's tasks with no status and `limit` 10: all four columns at once. Done is newest first; read on only while it is inside the last 3 days.
   - `search_tasks` for the user's tasks with `blocked` true.

   Then `list_attachments` for each open task you show, all at the same time: their plans and reports become links.

   Times: `activeBlock.createdAt` for a block, `startedAt` for In Progress, `completedAt` for Done; for anything else, when you learned of it. Read a single task only when you don't know what it is about, for example in a new session. If the project's rules say how to check the services, do it now too.
3. **Put each card in one group**, by your own judgment and not only by its status or block:
   - `needs_you`: only a real decision or action for the user: a plan or a result to approve, a question, a check. Work that waits for other work is not here.
     What waits for the user in a mate's session is the mate's to ask: its row only points there, with `who` "Mate" and `state` "in its session".
   - `running`: you, mates, subagents, gates and deploys.
   - `waiting`: teammates, outside people, other tasks, or a date (then with no `who`).
   - `shipped`: Done in the last 3 days. The page shows the newest 5; older ones need only `group` and `since`, for the count.
   - `down`: a service that is down, with only `name`, `version` and `since`.
4. **Write the file**: `sight.jsonl`, in a folder `sight` of its own in your scratchpad. One card per line, in any order, so that a later change is an edit of one line.
5. **Start the page's server** as a background command:

   ```sh
   d="<your scratchpad>/sight"
   cp "${CLAUDE_SKILL_DIR}/page.html" "${CLAUDE_SKILL_DIR}/sight.html" "$d"
   p=$(sed -n 's/.* port \([0-9]*\) .*/\1/p' "$d/address" 2>/dev/null | tail -1)
   exec python3 -Iu -m http.server "${p:-0}" --bind 127.0.0.1 --directory "$d" >>"$d/address" 2>/dev/null
   ```

   The last line of `address` has the port. The page is `http://127.0.0.1:<port>/page.html`. If the command ends at once and the page doesn't open, another program has the old port: delete `address` and run it again.
6. **Show the page.** In the Claude app: open it in the browser pane (`mcp__Claude_Browser__preview_start` with its `url`; `tabs_select` if it is still open in a tab), see that your cards are there, and bring the pane to the front (`mcp__ccd_view__show_pane`, pane `preview`).
7. Say in one line that Sight is open, with its address.

## Keep it live

- When something on a card changes (its group, stage, state, question or links), edit its line. Add and remove cards the same way. The edit itself is not news; what the user must decide or know still goes in the chat.
- Nothing changed: write nothing. The page counts the ages itself. Never read the board or ask a mate only for Sight.
- When you see a plan or report attached, add its link. On an older oneloop (see `links`) a replaced file gets a new address: read that task's links again.

## In the chat instead

When the user asks for Sight in the chat, as from a phone, or there is no `python3`. This copy doesn't update; draw it again only when the user asks.

- With a tool that draws HTML in the chat (`show_widget`): read `${CLAUDE_SKILL_DIR}/sight.html`, replace `{"__SIGHT_DATA__":true}` with `{"now": "2026-12-10T11:02Z", "updated": "16:02", "cards": […]}`, and pass the whole file as the widget code. Change nothing else in it. In the JSON, write every `<` as `\u003c`.
- Otherwise: write the same groups as a short Markdown list, Needs you first. Shipped gets one line per card.

## The data

```json
{"group": "needs_you", "key": null, "title": "Checkout and refunds clash", "needs": "Ship checkout or refunds first?", "replies": [{"label": "Checkout first", "text": "Ship checkout first, then refunds."}], "since": "2026-12-10T10:40Z", "problem": "Both change the payment table; shipping them together risks failed payments."}
{"group": "needs_you", "key": "APP-42", "title": "Prices in local currency", "who": "Mate", "state": "in its session", "stage": "plan", "since": "2026-12-10T09:05Z", "problem": "Shops abroad show prices in the home currency.", "solution": "Each shop picks a currency; prices convert once a day.", "risk": "Old invoices keep the old currency.", "links": [{"label": "Plan", "url": "https://…"}, {"label": "Task", "url": "https://…"}]}
{"group": "running", "key": null, "title": "Weekend support", "who": "Captain", "state": "comparing options", "stage": "clarify", "since": "2026-12-10T10:20Z", "problem": "Weekend questions wait until Monday."}
{"group": "down", "name": "api", "version": "a1b2c3d", "since": "2026-12-10T10:58Z"}
```

A closed card shows only its row: the title (in Needs you, the question first), who has it, the stage and the age. A click opens the rest: problem, solution, now, risk, links and answers.

- Every text is short, plain and in the language you use with the user. `title`: at most 6 words, your own wording if the task's title is long. `problem`, `solution`, `now` and `risk`: one sentence each, so that someone who never saw the task understands it. `now`: where the work stands, only when `state` can't say it. `risk` only when it is real. Never a password or another secret.
- `stage`: how far the work is. `clarify`: an idea still being talked through, with you or a mate, with or without a task. `plan`: the plan is being written or waits for approval. `build`. `review`: the user checks the result. `ship`: the gate, the merge or the deploy. Leave it out for work with no such stages, for a question about more than one task, and for `shipped`.
- `since`: when the card entered its group or stage; a new `state` alone keeps it. The board's time as it is, in Unix seconds, or the time now from `date -u +%FT%RZ`.
- `needs` (Needs you, your own questions only): the decision as a question. It becomes the headline.
- `replies` (Needs you, your own questions only): at most 2 answers the user can pick, the likely one first. `text` is the full message: a click copies it, and the user pastes it in the chat. With no clear answers, leave `replies` out.
- `who` and `state` (Running and Waiting, and a Needs you row that points to a mate): `who` is `Captain`, `Mate`, `Subagent`, `Gate` or `Deploy` (a running gate or deploy, whoever started it), written exactly so, or a person's name, or the key of the task it waits for. `state`: at most 3 words that add to the stage, like "fixing review notes" or "review PR #128".
- `key` is null for work with no task.
- `links`: everything the user may want to open for this task, in this order: `Plan`, `Report`, any other file the decision needs, `PR #131`, and `Task` last. Only full `http(s)` addresses. On oneloop they are the `url` that `get_identity` returns, followed by:
  - the task: `/#/task/<task key>`;
  - a file on it: the task's, then `?file=<name>`, the name percent-encoded. An older oneloop, whose MCP instructions don't name `?file=`, has the `htmlPreviewUrl` of an HTML file and the `contentUrl` of an image instead; other files open from the task.
