# Writing a oneloop page

The rules a plan, a task report and a period report share. Each template adds only its own.

## For the reader

- Write for a busy person who knows the product but not this work, and may read in a second language. They understand it on the first read. Short, but whole: say who does what, so no one guesses the subject or the reason.
- **The first screen answers in 10 seconds.** A plan: what is wrong, what changes, what it gives, and what the reader decides, with the options side by side. A report: the result, what the reader does now, what differs from the plan. One line each.
- **A picture first, then only what it can't say**: a value with a short label, or a bold answer and one sentence of why. No intros, no paragraphs, no caption that repeats the picture.
- Below the first screen, say each thing once and link to it from elsewhere. What few readers need waits behind a click: dropped options, findings, everything for developers.
- Name the place: the app, the screen, who uses it for what. Plain words, and one name per thing on the whole page. Explain the key word of the work where it first appears. Code names, settings and commands stand behind "For developers", never in a sentence the reader needs.
- Every number has its unit and period. A rule that limits a change stands next to the change.
- The page stands alone. It is clear to someone who never saw an earlier version, a talk or a review. Give the reason itself; who agreed, and when, can follow it but never replaces it.
- The template is a starting point, not a form: drop what doesn't apply, merge, reorder, rename, add. Keep its look.

## Visuals

- For each part, ask what the reader wants to know there, and find that question in the table at the top of `visuals.html`, next to this file: it names the block and has the markup to copy. Text is for what no block shows.
- Draw today and after as the same picture, with the same people and steps in the same places, so the difference shows by itself. Work with no screens needs pictures the most: what goes wrong today, how it works after, the life of the thing, how much better.
- One question per picture, within the limits `visuals.html` gives. If it needs more, make two pictures, or one with less detail. A picture that answers nothing is noise.
- A picture never misleads: a bar is as long as its number says, bars with one unit share one scale, a part of a total is drawn against the total, another ending is drawn as another ending, not as the next step.
- Colors mean one thing everywhere: `.new` green, `.hl` blue for changed, `.gone` red for removed, `.bad` amber for what goes wrong. The `.legend` names the ones you used.

## Screens

- Show real screens, captured from the running product with test data (say so where its numbers could pass for real ones), or for a plan, rendered from its own components: never a wireframe, grey boxes or a drawing.
- Cover the whole change: every screen it touches, in every state it touches (empty, error, a dialog open), and on phone or in dark mode where it shows there.
- Both sides of a Before / After pair show the same screen, state, data, viewport and theme. Every state and size that existed before gets a pair; a new one shows the After alone. Work with no screen shows the same numbers, diagram or component on both sides.
- A missing before is rebuilt from the code just before the work's first change. Where one side can't be made, show the other alone, say why in a few words, and give the missing side's exact words in the legend.
- **Show the part that changed, large enough to read.** `--x --y --w --h` cut it out of the page: all its marks, a little room around them, and enough of the screen to know the place, without cutting through a word or a photo. Changes far apart get a part each: at 375 px the left edge of every mark is in view before anything slides. Full screen and Compare show the whole page by themselves.
- Mark what changed, one dashed box per part. On the After: `rect.new` for what was added, `rect.hl` for what changed or was replaced (for a changed value, its field). On the Before: `rect.gone`, only for what is no longer there. A screen that is new or rebuilt as a whole gets no marks: the legend says what came and what went. The legend under the pair names each mark in the picture, with the new words themselves where they fit.
- All these numbers are the page's own CSS px, whatever the image's size: read an element's box with `getBoundingClientRect()` as you capture. The svg's viewBox is the whole image; `--page` is its width when that isn't 1280, also for an image of one dialog or menu.
- Capture at 1.5 times the size (`deviceScaleFactor`), so an enlarged part stays sharp, and save as JPEG.

## The file

oneloop shows a page without a network, so the page you attach is one HTML file with everything inside: `page.css`, next to this file, in a `<style>` in place of the template's `<link>`, and each image as a `data:` URI. Under 10 MB. Keep the theme switcher at the top of `<body>`. Write the addresses of links in full.

A script inside the file may do what the page's own tabs and switches can't, such as filter a long table. Use one only when the description of `create_attachment_upload` says that an HTML file opens with its scripts: an older oneloop blocks them.

Look at the whole finished page before you attach it, every tab and slide, at 1280 and 375 px wide. Read its first screen as the user would: is it clear in 10 seconds? Then check that every image shows, every mark sits on its part, every link lands on what it names, every tab, full screen and Compare opens (a button's `popovertarget` is the id of the `.z` or `.sides` around it), and no id is used twice.

## Links

A message that hands the user something to look at ends with its links, so they can open it at once: `[Plan](…) · [Report](…) · [PR #12](…) · [Task](…)`, only those that matter now. Full addresses, never a file path or "attached to the task".

On oneloop, an address is the `url` that `get_identity` returns, followed by `/#/task/<task key>` for the task, and `?file=<name>` after that for a file on it, the name percent-encoded. The address of a plan or a report stays the same when you replace the file. An older oneloop, whose MCP instructions don't name `?file=`, has only the file's `htmlPreviewUrl` (`list_attachments` has it), which changes with each file: read it again.
