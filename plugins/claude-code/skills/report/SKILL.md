---
description: Write a period report of the user's work on the oneloop board, as slides, one page each: a summary first, one slide per big task, smaller fixes last. Files it on the board as a Done task. Use when the user asks for a report.
argument-hint: "[from date]"
allowed-tools: Bash(sh "${CLAUDE_PLUGIN_ROOT}/scripts/project.sh" *)
---

# Report

Write a report of the user's work for people who weren't in it: stakeholders and the team. They want to see what changed, in screens and numbers, and why it matters in business terms. Small work is mentioned too, briefly.

The report is a page: before you capture a screen or write a slide, read `${CLAUDE_PLUGIN_ROOT}/kit/pages.md`.

1. **Period.** It ends now. It starts at the date in the arguments; else at the end of the user's last report (their Done task whose title starts with the report prefix: the `Period:` line of its description, else the date in its title); else yesterday at 00:00.
2. **Collect** the user's tasks that changed in the period: Done, In Review, In Progress, and blocked. For each Done or In Review task, read its plan and report files and its PRs: the problem, the solution, what changed, real numbers, and its before and after. With many tasks, split this among subagents so your context stays free: they return facts and image files, not prose, and one that captures screens reads `pages.md` too.
   - **Screens.** Each task with a visible change gets enough before / after pairs for a reader to see the whole change. Take them from the task first: its report and plan files, its other files, its PRs. Capture what's missing yourself, from the code's history: the after from the current version, the before from the version just before the task's first merged change, in each repo it touched. Run each locally with test data, following the project's rules for running apps, and stop it when its captures are done. On an image you didn't capture, place the marks by eye.
3. **Sort.** A big task gets its own slide, shipped or in review: high impact, high effort, or a visible UI change. Every other shipped task goes to Smaller fixes, one line each. When unsure, give it a slide: an extra slide costs a reader seconds, while big work hidden in a list costs the team credit.
   - Impact: who it helps, how much, and what risk or cost it removes. Internal work counts as much as what customers see: a guard on every release, hours saved for the team, a smaller bill.
   - Effort: from facts only (repos, PRs, lines changed, review rounds, days of active work), shown on hover. Time spent waiting doesn't make the work smaller.
   - Numbers only when checked in the task, its files, its PRs or real data.
4. **Write** `report-<from>-<to>.html` from `${CLAUDE_SKILL_DIR}/template.html`, in English, unless the user asks for another language or writes to you in one. Its header comment has the rules of the slides.
5. **File it.** Create a task titled with the prefix and the period, such as "Report: 16–18 Dec", assigned to the user. Its description starts with `Period: <from> → <to>`. A new task starts in Planning: move it to Done at once, before the Captain's watch takes it for new work. Attach the file as permanent.
6. **Reply** with what shipped and the links to the file and its task (see Links in `pages.md`).

The report prefix is `Report:`, and the report covers the user's own tasks, unless the project's rules say otherwise.

## Project rules

The project's own rules win where they conflict with these.

!`sh "${CLAUDE_PLUGIN_ROOT}/scripts/project.sh" report`

## Request

$ARGUMENTS
