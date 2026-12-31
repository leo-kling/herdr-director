# Director

Director gives you a team of coding agents in one Herdr tab. You talk to one of them, the lead: it splits your request, hands each part to
another agent, then reviews and merges what comes back. You answer the questions that need you.

## Agents: add it with its installer, do not copy the files

A copy of `mods/director/` opens, but has no updates, uninstall, **New tab** entry, shortcuts, commands or skills. The installer adds them, in place of
Herdr's own steps to copy, rename and merge. You can read it first: `get.sh`, then `install.sh`.

1. **Ask the person first, and tell them:** by default, the agents that Director starts run commands without asking and without a sandbox.
   The lead starts so when the tab first opens, and [Settings changes it](https://leok.dev/director/docs/getting-started/#to-be-asked-first) after that. Then what it does outside its folder ([Watch out](#watch-out)) and what the installer
   adds: a clone in `~/.local/share/herdr-director` (keep it: updates use it), `mods/director/` and `data/director/`, an entry in `programs.json`, one in `keys.json`,
   commands in `~/.local/bin` and two skills in `~/.claude/skills`, linked into their other Claude accounts. Wait for their yes.
2. Run this. `--yes` because they answered you. It never uses `sudo`:
   `curl -fsSL https://raw.githubusercontent.com/leo-kling/herdr-director/main/get.sh | sh -s -- --yes`
3. It worked if it says `Director … is installed`, or `updated` or `up to date` if it was there. Tell the person to open a space on their project, then **New tab → Director**.

Director is already there? Ask, then the same line updates it. Never add a second one under another name. If only its files were copied, it adds the rest.

The lead (Claude Code, Codex, Antigravity or an agent you add) runs in the left
half. It hands each task to a dev (Claude Code, Codex, Antigravity or another agent Herdr knows, each in its own
Git worktree), merges on your computer and, by default, asks before pushing. The right half lists the project's devs live, with their state and usage, and shows a dev's
own terminal when you click it. A side panel on the far right shows the changed files, the tickets and the plan usage. A thin
bar on top shows the project, notices and controls.

Ready-made workflows start work by themselves in your own n8n, and each project can keep its own tools with mise, which is optional. Read [the guides](https://leok.dev/director/docs/). For agents: [llms.txt](https://leok.dev/director/llms.txt).

![Director in three steps. You ask: a request to the lead. Your AI team builds: two devs at work, one in review. You decide: a question with an Answer button](preview.png)

## Director design system

Read [docs/DESIGN.md](docs/DESIGN.md) before you draw anything. It explains the names used below, such as `action`, `quiet`,
`settingRow` or `size.properties`.

## What you see

The tab has four regions; every pane is a copy of the `director` mod except the two terminals.

1. **Bar** (full width, top, one 44px row under Herdr's pane strip: `BAR` in `main.js`). `renderBar` in `shell.js` draws it.
   The **project menu** (mark, project name) opens the entries of `commands.js`: **Search**, copy the path, **Project tag**, copy the
   version and commit (an asterisk marks local changes at installation), **Settings**, **Changelog**, **Check for updates**,
   **Restart lead**, **Swap lead and devs**, **Reset the layout** and **Exit Director**. Then the pages of `boardPages`, with an icon,
   a word and a count. The current one has the neutral selection. Decisions turns `action` and counts only when a question waits, and its
   tooltip says **2 decisions need you**. It stays plain when only lead choices are unreviewed. Decisions and Board show a warning when the
   tickets cannot be read. Marks lie on the icons and the count of Board has its room, so nothing moves when they come.
   `barStep(width)` picks one step per width, the same on every page: the words of Autonomy and Away go first, then the last pages go in
   **More** (5, 4, 3, then 2 stay out), then one menu holds them all, and last the project is only its mark. The menu names the current page
   when it holds it, and has a dot and a tooltip for a hidden page that waits. Herdr measures no text for a mod: `room()` reserves the widths.
   On the right, `barNotices` gives **one message at a time**, the most urgent first, and **+N** for the others: an error, a lead waiting
   for its restart, a notice, a playbook not read, an agent that the lead proposes, an update, then an offer (the logo, or Director with each project). A click opens all of them in a popover, in full,
   with their actions. An error stays until it is repaired, a notice can be dismissed. A proposal (`proposal.js`) has the lead's reason, **See it**,
   which opens the Add page of that agent in Settings, and **No thanks**.
   **Lead outdated** appears when the lead's playbook is older or unknown. **Lead hasn't read the playbook**
   appears if the first turn ends or runs for two minutes without acknowledgement. Either one triggers
   one reminder when idle. Its actions are **Tell it to re-read** (again when idle) and **Restart lead**. It
   disappears once the lead acknowledges the current playbook.
   **Check for updates** runs a fresh check (`director-update check --max-age 0`) and shows **Checking for updates…**, then
   **Director is up to date** or **Check failed** with the reason for 5 s. A known release shows **Update to vX** with its notes.
   A bare shell offers **Start lead** or **Start anyway**, the only filled button of the bar.
   **Two marks say the modes**: what happens to reviewed work (**Local**, **Ask**, **Auto push**), then what the lead decides (**Cautious**,
   **Product**, **Free**, **Custom**). `integrationOf` and `decisionLevel` give each one an icon and a word, `modeIcon` its ink: gray, or
   amber when the lead goes ahead without asking. `autonomyTip` says both in a sentence. The room of the widest words is reserved. Two arrows to the
   right are never used here: they mean a session that never asks. The marks open **Autonomy** (`autonomyFields` in `settings.js`): the integration level, both branch options, the preset (**Cautious**, **Product**,
   **Free** or a custom mix) and, under **Customize**, every choice. It reads the current project only, shows **Ask** and **Cautious**
   when nothing is saved, and saves at once to `projects[<root>].lead` in `state.json` without restarting the lead.
   Choices stay within your request and the lead records each on the Board or in a `Flagged:` ticket comment.
   Enabling categories or raising Integration in the bar or Settings sends one reminder to the
   idle lead to revisit open choices with `decide take`. Rapid clicks count as one change.
   Skip the reminder if only user questions, quoted limits, deferred or external waits remain.
   Then **I'm away**, **New ticket**, a dialog over the page, and **Settings**. The bar sits above terminals: its controls are `quiet`, so a
   click leaves the keyboard where it was, and a menu gives it back when it closes.
   While panes are made or sized (first opening, **Reset the layout**, a new layout, a window of another size), one loading screen
   covers the whole tab. It goes with a short fade once every pane has its size and its first content. It stays 0.4 to 25 s, never over
   another tab, a page or a dialog (`cover.js`). It shows
   the D 40px (`brand/Director-mono.svg` in coral or the accent), "Setting up Director…" 15px, a dim 12px phase and a 240×5px progress bar in the Director
   accent. In a pane below 140px high it is a row with a 16px icon, "Director" 13px, the same phase and a
   120×5px progress bar. The phase reads "Starting…", "Creating panes…", "Sizing panes…", "Balancing columns…" or "Loading the project…".
   Showing the Inspector uses it for about a second, with "Opening the Inspector…" and no phase. Hiding the Inspector is one move, without it.
   While the window is hidden it reads "Waiting for this window to be on screen to set up Director…".
2. **Tech lead** (left half). The header pane named `Tech lead` sits above the native terminal.
   **Terminal** is the default. The segmented **Brief | Terminal** control remembers the view per project.
   Brief expands this header above the still-attached terminal. Returning restores the terminal and its focus.
   The header is one line of 36 px.
   - Brief shows recent plain-text exchanges, the latest report’s check totals, Board decisions,
     CI, integration evidence, waits, live dev states and the handoff. Each update names its source.
     The exchanges of a lead other than Claude Code and Codex cannot be read: it says so, with **Open terminal**.
     Closed tickets contribute their results only while among the ten most recently updated.
     **Answer** opens the question in Decisions. Empty projects offer **Open terminal**.
     If the Board is editing another ticket, it keeps that edit, asks you to finish it first and drops the request. A decision always opens.
     If the tickets cannot be read, the Board says so and opens the latest request at the next good read. Leaving the
     Board or changing project cancels it.
     Keep the last sync and **Message your lead…** below the scrolling updates. In a short Brief
     with decisions, let them scroll with the cards so the questions remain reachable. Enter and **Send**
     submit one message. **Queued** waits for an idle lead and **Sent** confirms delivery.
   - The line shows the lead's face and name when the team has one, the icon and the word of its state, then engine, model and effort.
     A session that never asks shows two gray arrows to the right, with **Auto-approve** when there is room. A limit near its end or a lost
     argument shows a warning. Each has its reason on hover.
     Then come a small ring for the context with its percent, **Brief | Terminal**, the pins once there is one, and **⋯** (Pin last exchange, Pin copied message, Lead settings, Restart lead when idle).
     Each exchange in Brief has a pin too (Claude Code and Codex only). The pins open a list, newest first, with **Unpin** and **Undo**. A click scrolls the terminal
     to the message and selects it. If it is not surely the same message, a dialog shows the saved copy and says why.
     Hover over the state for the account, access, folder, tokens, cost, skill and every limit.
     In a narrow pane the agent's name goes first, then **Auto-approve**, the model, the state's name and the context. The arrows, the switch and the menu always stay.
3. **Dev team** (right half, balanced with the lead in terminal columns). The `Dev team` header
   shows the live count and how many wait, a filter by agent and the way to Settings → Agents. The filter lists each agent allowed
   for new devs with its count and account; an agent that is not installed is dimmed, and a dev still running on an agent removed
   from the list keeps its line. Hover over an agent for its stats, from data already polled (no process per hover): the devs running
   on it (`Running now: 2 devs (Dev #3, Dev #5)`), the account, model and effort defaults, the mode, then
   **Plan usage** with one text bar per window (`5h ▓▓▓░░░░░░░ 31% used · resets 15:40`, then `Day …` and
   `Week ▓▓▓▓▓▓░░░░ 58% used · 31% of the week gone · resets Dec 22 09:00`) and a verdict from the worst window,
   named when several are shown (`Week: …`), by share used and pace (projected use at the reset = used ÷ share of
   the window gone, floored at 5%): **Nearly out** from 90% used, **Burning fast: out around 14:20 at this pace**
   when projected at 100% or more, **Getting high** from 75% used or 85% projected, **Plenty left** under 50% used
   and 60% projected, else **On track**.
   Without figures it says why: `No usage report yet`, `… for this account: it shows after its first
   session`, `Basic agent: no usage data`, or multiple account devs. Multiple accounts show a warning after the count and hide account usage.
   - **List** — Groups in this order: **Needs attention**, **Working**, **In review**, **Waiting to start**, **Idle**. A click folds one.
     A row has two lines. The first has the ticket title, the reported progress and the age. The second has who, the ticket ID, the
     step, the worktree and the model, then the share of the context used. A narrow row drops its last words whole, then the age and the context.
     The icon tells the state, and turns only during work. **Needs lead**, **Waiting for …**, **Stopped**, **Quota reached** and
     **Disconnected** are also written. A terminal number takes precedence over a saved ticket number.
     Two small arrows mark a session that never asks, a warning a limit near its end, a note the notes not read yet. Each explains itself on hover.
     Under the pointer or the keyboard, **Notes**, **Open ticket** and **⋯** (Show terminal, Show its files) replace the figures.
     Select a branch in Files to highlight its row. Click a live dev to watch its terminal unless it already has its own pane.
     A review keeps its row while a worktree has `director/<slug>` checked out. Click it to open Files on that branch.
     Queued requests, starting devs and stopped assignments stay separate from the live count.
     An empty list invites the user to enter a first goal in the lead terminal.
   - **one dev** — Its row stays on top with an arrow back to all devs. The bottom pane shows the dev's live terminal under
     `Director · Dev #N · <task>` or `Director · <task>` when unnumbered. With the list shown, that pane
     shrinks to its minimum, 12px above the window's bottom edge, and holds a blank, silent shell.
4. **Side panel** (optional, far right, full height under the bar, minimum + 320px, pane `Inspector`). Herdr supplies the pane title. The Inspector fills the
   pane. Its 36 px header has **Files**, **Tickets** with the open count, **Notes**, and a button that hides the panel.
   The line of plan usage stays at the bottom while the list above it scrolls. The panel works down to 280 px.
   - **Files** starts with the worktree menu: the main checkout first, then each linked branch without its `director/` prefix, with
     its dev and state. Hover over a line for the path, the branch and each dev's number, slug, task and open tickets.
     The menu also compares with `Since <branch>` or `Uncommitted` in a dev worktree, and refreshes. It has a search above seven lines.
     Beside it are **Changed | All** and **+** (New file). A line for the dev of the worktree opens its ticket. Then come a total line
     (`12 files · +340 −25`), and the files: name, folder dim, `+n` in `ansi2`, `−n` in `ansi1`, and a status
     letter (M `ansi3`, A `ansi2`, D `ansi1`, R `ansi6`, U conflict in `ansi9`). Outside Git, a plain tree of the folder.
   - **Tickets** shows the open count, **Display** (Show done) and **+** above a list in groups: **Needs you**, **In review**, **Doing**,
     **Blocked**, **To do** and **Backlog**. A row has the icon of its status with its progress, the title, the priority when it is high or
     **NOW**, and who does it. Hover over it for the ID, the full title, a pause and what it waits for. Click it to open the ticket here.
   - **Notes** shows the inbox of the dev of the selected worktree, and a field to leave an instruction. What is typed there stays, for each dev, until it is sent. Without a dev it says so.
     The same notes open in a dialog from the row of a dev.
   - **Plan usage** is one line at the bottom: each agent with its highest share used, the fullest first. Click it to unfold every account
     (the choice is remembered per project, and the line steps aside while a ticket is open in the panel). The figures come from the
     main copy's poll (the accounts of the allowed agents, every 16 s and as soon as the account changes or a limit resets, then the
     lead's own when it is another one). An account shows the agent, its label (`default` when unknown) and a short verdict; below, its
     first two windows (`5h`, `Day`, then `Week`), the second giving way to a later one with a worse verdict. When two limits
     of an account share a window (Antigravity's model groups), each also names its group. Bars stay neutral, amber from 80%
     used and red from 95%. Hover over a bar for its window, share used and reset time, over an account for the agent, who uses it (Lead,
     Devs or both) and every window. Before any figure it reads "Plan usage: not reported yet".

The **Board** page starts with one 44 px line: **Open | Active | Backlog | All**, then search, filter and display options.
Below 640 px the four views become a menu. Hover over them for the open count, the dev
slots in use and the wake status. Filters in use add a second line. Each project remembers its last view.

- **Board** (default) places the columns side by side: 300 px wide, down to 190 px when that shows them all, else they
  scroll. A column holds only the cards on screen, so Herdr accepts no handler inside a card: the column reports the pointer, and the
  height of a card is computed from what it holds (`cardOf` in ticket-board.js). A card has its ID and owner, the status icon and up to
  two lines of title, one line in color for what needs attention, or its step and the time left, then its small facts. What does not fit becomes **+N**.
  Collapsed columns take 40 px and hidden ones are listed at the right.
  Drag a card by any part: past 5 px it lifts, follows the pointer and leaves its outline behind. The checked cards go with it. A line shows
  the place the order gives it. Near an edge the column or the Board scrolls one card or one column at a time.
  **Esc**, a release outside the columns, another window, a resize or a view change puts the card back.
- **List** shows 36 px rows under sticky group headers with counts. Rows show the priority, ID, status, title, the line in color,
  then links, comments, CI, labels, estimate, age and owner. Labels and age give way first in a narrow pane.
  With a ticket open at the right, the rows end where its panel starts: age, estimate and owner leave first, as far as the room asks.
- Both group by status, priority or owner, and the List by label or not at all. A ticket with several labels shows once, under the first.
- Every change saves one property at once with `changeTickets`, on the condition that nobody else changed it. The message offers **Undo**,
  except after **Force now**, a pause or a return to a status that needs a reason, or when the change or its undo would clear
  finished steps, progress, the reason for an estimate or an investigation report.
- **Decisions** (`decisions.js`) reads like an inbox: a 340 px list, and the decision beside it, its text at most 720 px wide.
  Under 900 px it shows one part at a time, with an arrow to go back.
  - The list has **Needs you** (the oldest first), **Lead chose** with **OK to all**, **Later** and **Done**, which starts folded. A row of 56 px
    has the question, its tickets, the dev and how long ago it was asked. **Draft** marks an answer that was not sent.
  - The page opens on the oldest question, and so does every answer sent: the next one is already there. With nothing left it says so.
  - The header names the first ticket, one click away. Under it: the question at 20 px, who asked and when, the recommendation with its reason,
    the categories, any quoted limit, and each option with what it costs and its number.
  - Nothing is chosen in advance. A click or `1`…`9` chooses, a second one takes it back, and **Send answer** or `mod Enter` sends. A note goes with
    the option, or is the answer by itself. `H` opens **Later** with days ahead. **Ask the lead…** comments on the ticket and leaves the question open.
  - A draft belongs to its decision and its revision. It outlives another decision, another page and the tab. When the question changes, the
    page says **This question changed** and sends nothing until **Keep my answer** or a new choice. When it is settled meanwhile, the page
    keeps the words under **Copy · Discard**.
  - A choice of the lead has its options to read, **OK** (`Enter`) and **Revert…**, which asks first and creates a ticket.
  - **New question** opens a form in the same place. Esc or another decision leaves it as it is, **Cancel** throws it away.
  - Coral is for the questions that wait, the chosen option, the one filled button and the focus. Lead choices and done ones are quiet.
  - The page reads what the Board read and writes through its queue: no process of its own.
- **Chat** (`chat.js`): a 340 px list on the left, the conversation on the right with its people in the
  header. Under 900 px it shows one part at a time, with an arrow to go back. Text is at most 720 px wide.
  - Its entry in the bar has a dot while a conversation waits for the user. `director-chat` writes which ones in `wake.json`, which the
    app already reads for its reminders.
  - The list has **Needs you**, **Waiting for an answer**, **Talking** and **Settled**, which starts folded. It is a `rowList` with rows of 56 px: an icon, the title, then
    words for where it stands (**Asks you**, **Waiting for Dev #2 · 4 min**, how it ended). The time is written once: words that say how long it waits have it. Under **Talking**, a row where nobody waits has its title, its ticket and its time on one line. `chat-model.js` has these rules, without any drawing.
  - A band at the top says who waits for whom, since when and what they do now, or how it ended. For a question to the user alone, it is one line with **See the question**. A question and a poll are filled cards: who is asked, the answer or
    the bars with their names. Yes and No are marks, so they are quiet buttons.
  - A message shows its first paragraph and folds the rest. A strip of 24 px under it holds **Show details**, the marks with word and count, and on hover or keyboard focus
    the ones to put. It is always there, so a mark that arrives moves nothing.
  - The messages are one Tab stop: arrows, `Enter` for the details, a letter for a mark, a number for a vote.
  - At most 24 messages are drawn at once, with **Show earlier messages** and **Show later messages**: Herdr stops a draw at about 50 ms.
  - Messages of one person within 5 minutes share one name and time. The user's own sit on the right on a filled surface. A line marks
    each day and the first new message. Code between fences keeps its lines, scrolls sideways and has **Copy**.
  - Beside the list, the conversation follows the arrows. On a narrow page they only move, and Enter opens. `Esc` leaves the form or the
    conversation, and `mod Enter` sends, starts or closes. Coral is for **Send** and the focus only: the other buttons are quiet.
  - **Invite** and the names after an `@` are menus. The second one opens `beside` the composer, which keeps the keyboard.
  - The page has its own focus and router. It writes `directorTyped` on the Board's view while a field or a menu has the keyboard, so that
    the keys of the application stay out of what is typed.
  - Text from agents is drawn as text. Only fences, `` `code` `` and known mentions change its look. No link, no Markdown, and no
    control or direction character.
  - Under the messages: the composer, or the same place asks for a summary or says who closed it. A paused
    conversation shows why and **Let them go on**, which sends a message that wakes the devs who were stopped.
  - While the page shows, it compares the text of `index.json` every 2 s and runs `director-chat` only after a change, for the list and
    the messages it does not have. Hidden, it does nothing. New messages follow a reader who is at the end. Else the page stays
    where it is and shows **3 new messages ↓**.
- **Team** is a list of people (`team.js`): rows of 52 px in a column of at most 960 px, the lead first. A row shows the picture, the name
  over the role, the agents they run on, and what they do now. That last part opens the ticket. An agent that cannot run replaces the role,
  in the attention color. Someone who gets no work is muted. **⋯** or the right button edits, stops giving work, moves, duplicates or
  removes. The header has **How the lead assigns work** (**Team only**, **Team and lead**, **Lead decides**), a search (`/`), **Import** when
  another project has a team, and **New teammate**. A line above the list warns when nobody can take a ticket. Without a teammate, three ready
  teams follow the lead as rows. Under 720 px the agents leave the row.
  A teammate's page works like a ticket: the picture, name, role, **What to give them** and **How they work** on the left, and at the right
  (264 px, below on a narrow page) what they do now, **Runs on** with up to six agents, best first, and **Assignment**. It keeps **Save**
  (`mod-enter`), because `director-team` takes the whole card. A change made elsewhere meanwhile is named and needs a second **Save**.
  **Esc** goes back, and asks once before it drops edits.
- **Workflows** reads everything through `director-workflow`.
  Without n8n it offers **Start n8n on this computer** and **Use an n8n I already have**, then shows the setup step by step.
  The list has one line per workflow: the state of its last run, its name, its trigger in words, when it last ran, its switch and **▷** to run it.
  **↑ ↓** move, **Enter** opens, **⌘Enter** runs, **O** turns it on or off, **N** opens it in n8n, and a right click shows the same as a menu.
  New ones come from **Upload** (**U**, or drop the file), **From an example** (**E**) or **Ask the lead** (**A**), which opens a ticket for the lead.
  **Options** shows the workflows of other projects and lets workflows run commands in this one.
  A workflow opens as a drawing on n8n's own grid. Drag a step to move it, or drag from an output to a step to connect them.
  Drag the background or scroll to pan, and pinch or ⌘ scroll to zoom. A click opens the step's panel, 320 px on the right (the whole page below 760 px): its last output or error,
  name, settings and links. The name of an output stands beside its port and the line starts after it. Changes stay on the page, with undo and redo, until one **Save**.
  When n8n has a newer version, nothing is sent: **Changed in n8n** offers **Reload**, which keeps the edits on top and names
  what both sides changed.
  The keyboard does the same: arrows pick a step, **⇧** or **⌥** with arrows move it, **Enter** opens it, **C** connects, **D** turns it off,
  **Delete** removes it, **+ − 0 1** zoom, **⌘Z**, **⇧⌘Z**, **⌘S**, **⌘Enter** runs and **H** shows the past runs.
  One button is coral at a time: the next thing to do. A selected step has a neutral border, and its icon says who does it.
  A run lights up each step with its state and duration. The strip above the drawing says who has the next move and leads to the
  ticket or the question. **Runs** lists the past ones.
  Workflows that run commands ask for **Allow commands** once per project.
- **A2A** (`a2a.js`, `a2a-model.js`) is one column of at most 720 px: replies to send, conversations that wait for the lead, connections, then
  **Add a connection**. Without a connection it offers the three services and runs no command. A new bot asks for a name, its token and where to keep it.
  A connection's page has its mode, channels, pinned rules and people, then **Activity**: its conversations and problems. Each choice applies at once.
  It reads one file every 2 s and runs `director-a2a` only when something changed. A conversation opens there, with the reply and **Send**, **Edit**
  and **Discard** (`a2a-talk.js`). A ticket for work asked there has an **A2A** badge. Outside text is drawn as text, like in Chat.

What needs attention, the most urgent first (`ticketNote`): a question for the user, failed CI, a dev that works on someone
else's ticket or despite a pause, the reason of a block, a `Flagged:` comment, a canceled dependency, a report to read, what
the lead does now, a dev that starts or stopped, a request not sent yet, a missing dev slot. The others show on hover.
During **I'm away**, new flags on selected tickets appear under **Flagged for review** in the return summary.

Tickets use attention for `blocked`, review for `review` and doing for `doing`.
The assignee remains the owner. The Board, the List and the ticket's **Dev** row show who is working alongside the owner.
Hover for the owner, current activity, last dev, slug and task. A row of the side panel shows only who has the ticket.

- A working dev has a green dot on the owner's mark. Director checks the local terminal's project and full slug,
  plus the launch instance when known. The live number takes precedence over the saved number.
  Until a live terminal reports its state, the state reads **unknown**. A closed ticket or a ticket without a matching live dev
  keeps its saved number: hover for `last: Dev #N · <slug>`. A later launch can reuse the number.
- Otherwise, **Lead · preparing**, **reviewing**, **integrating** or **fixing** appears in the review
  color for 30 minutes. Then it dims and gains a question mark. Hover to see how many minutes
  ago the lead set the activity.
- **A dev works on a lead ticket** or **A dev works on a ticket of yours** flags a different owner.
  **Its dev is still working** warns when the dev is active despite a pause, block, dependency or decision wait.

Hover over a **CI** badge to see the short commit SHA and how long ago Director checked it.
Before the first check the tooltip gives the target and its registration age. In review it also
explains whether the ticket awaits checks, failure verification, a manual check or final confirmation.

In the side panel, **Display** › **Show done and canceled** adds the closed tickets, with dim titles. **All** does so on the Board.
Both remember their settings for each project.

**Settings** is a dialog of 960×680 (at most 90% by 86% of the window) with a 200 px list of five categories. **Projects**: **General**,
**Startup**. **Lead**: **Tech lead**, **Autonomy**, **Automation**. **Devs**: **Dev team**, **Agents**, **Disk**. **Remote & A2A**: **A2A**, **Connections**,
**Pull requests and issues**. **Director**: **Appearance**, **Keyboard**, **Changelog**. Under 720 px wide the list becomes a menu in the header, with the same
categories, as in the command menu. **Search settings** (`/`) finds a page or a row (`findable`). Every page is one 640 px column, so its left edge never
moves, and starts with its title, what it applies to (**This project** and its name, or **Every project**; nothing on **Keyboard** and **Changelog**) and one line at most. `view.openSettings(section, target)` opens any of them. `target` is an
agent's key.

- **A row** (`settingRow`) has its label and hint on the left and its control on the right. Under 560 px the control goes below.
  Hints are always visible: a tooltip only repeats a cut text.
- **Every change is saved at once.** `saveSetting(view, cx, id, apply, how)` queues it, shows it, writes that field alone and marks
  the row **Saved** for 1.5 s. A failure puts the old value back, and says why on the row with **Retry**. A text field saves on
  Enter and when the keyboard leaves it. Closing the dialog waits for the saves on their way. A reload never touches the field
  being typed in. If a reload fails, the page stays with a line on top and Director retries.
- **Startup**: **Open Director with each project**, and under it whether it works, was put back or is blocked, with the reason. In **General**,
  **Open Director with this project** is **As everywhere (On)** or **(Off)**, **Always** or **Never**. Both use `startup.js`, and are not there without it.
- **Tech lead**: the agent, then model, effort, permissions and account. Claude Code and Codex are side by side. With another agent
  on this computer it is a menu: **Not tested yet** under a line, then those with basic support, which cannot lead, dimmed. Picking an untested one first
  says what it lacks, once, with **Use …** and **Keep …**. If it needs **Wake on events** or a sign-in, a button goes there. Going back to an engine
  restores what it had while the dialog is open. When the running lead really differs from its settings, a strip at the bottom
  says with what it runs and offers **Restart lead**. An unknown value is never a difference.
- **Autonomy** has the same controls as the bar's popover (`autonomyFields`): the integration level, **Branches** and
  **Open PR/MR** (off while Branches is off), **When to open it** once both are on, then a preset and one switch per decision, the sensitive ones apart in the
  attention color. See [settings compatibility](CONTRACT.md#lead-decisions-per-project) for old values.
- **Dev team** says that running devs keep their settings. **I have read and understood** comes before
  **Allow multiple account devs**.
- **Agents** is a list: icon, name, state, **Default**, a switch, and **Not installed** folded below. A row opens the agent's page.
  The default agent cannot be turned off. The first change records the explicit list of allowed agents.
  - **Full support**: model, effort, permissions, account. On the lead's engine, Account reads **Same as lead · <label>** while
    multiple accounts are off. A model list that is a fallback says so under **Model**. An effort list that is empty reads
    **Not adjustable**. Saved IDs stay selectable.
  - **Antigravity** (`agy`): its models are the labels of `agy models`. ID and label variants share one entry. Its
    account is one read-only line.
  - **Basic support**: permissions and an optional command. A basic default disables **⇄ Swap**, which gives the reason.
  - **ACP agents** show their state above the usual settings, with the button that helps, then **In this project** and **In every project**.
- **Add agent** (`agents.js`): search by name, description and publisher. The agents to add found on this computer come first, then the others to add (one the user installs from its website reads **Not installed**), then **Already added** and **Already built in**,
  then **Cannot run on this machine** with the reason. ↑, ↓ and Enter work from the search field and **Esc** goes back. The next
  page goes from there to a ready agent: publisher, license, exact command and **What will be installed** (each part with its version, source and
  size), then one button in a foot that stays on screen. The foot shows the progress with **Cancel**, or what failed with **Continue** or
  **Try again**. An install goes on when the page or Settings closes. Then come the first start, **Sign in**, the model when there are several, and **Use in this project**.
  An agent outside the public registry says so. What it needs first shows before **Add** and again when it does not start.
  - **Local model** (`local.js`) is its own row above that list, marked **Experimental**. One page proposes one model for this computer: what it
    is good at and not for, speed, download, memory, whether we tested it, and **What will be installed**. The other models and **I already have a
    model** (a server that runs here, or a file) are folded below. **Download and set up** starts it. The foot has the time left, **Pause** and
    **Cancel**, then the result of a small task. With 8 GB of memory nothing is recommended, and a small link tries a small model anyway.
  - Its agent's page adds the model with **Change model**, its state and memory with **Stop now**, its speed with **Try again**, and its disk.
    A model that stopped shows its last log line and **Start again**. **Remove** waits until no dev uses it, and says how much disk comes back.
- **Connections** (`connections.js`) keeps **Save** and **Cancel** on its form: a half-typed connection is not a setting.
- **Auto issue** defaults off for each project. A paused status keeps it on and explains the remedy.

The **editor** is a window of 1100×760, or less when Herdr's is smaller: the file, a
status bar with `Find  ⌘F`, `Line  ⌘G`, `Wrap`, the language name, and **Save  ⌘S** when edited (**Ctrl** elsewhere than on a Mac).

## How it behaves

- **Agent states**, for the lead dot, dev cards and ticket rows: working = a mint dot pulsing opacity 0.4 → 1 every 1.2 s; blocked = an `ansi3` dot
  with **Needs lead** on dev cards; idle and done = dim dot, `idle`. Headers refresh every 4 s from `director-status`.
- **Model and effort** in the lead header and live dev cards preview the role's settings until the terminal
  reports its own values. The tag’s tooltip names the source of each value even when the visible
  tag shrinks to the model alone. The **Start lead** tooltip also previews the selected model. Director looks up
  defaults in the background with `director-status defaults` and reuses them for three minutes per engine and account.
  Settings requests fresh defaults when opened and when the effective engine or account changes.
- **Opening**: palette → **Director**, or New tab → **Director**. One Director tab per space: opening it again
  selects the existing tab. In a remote space it shows "Director needs a local space. Remote spaces are not
  supported." The first open builds the layout (one pane action per 150 ms step) and focuses the lead.
- **The lead pane** runs a shell that stays when the agent quits; the agent starts in the space's folder with
  its role and the full playbook in its system prompt (Claude) or the role and playbook path in its first
  message (Codex) and `mods/director/bin` first on its PATH. Claude reads that prompt from a private file, so
  the playbook is in no command line. If Claude Code cannot use the file, the lead starts with a short prompt that tells it to
  read the playbook.
  **Start lead** types the lead command back into that shell.
- **Dev cards**: click a live one to show its terminal in the bottom-right pane; **← Devs**, picking another, or the
  dev exiting brings the list back. A dev already open in a pane of its own is not clickable.
- **Swap lead and devs** in the project menu opens a second step, **Swap and restart the lead**, that says who leads next.
  It exchanges the lead and dev roles (engine, account, model, effort, mode) and restarts the lead.
- **Exit Director** opens a confirmation even with no agents running. One line says what stops and what
  stays, and an attention line names the worktrees with uncommitted work or that could not be checked. **Details**, folded, lists the lead
  and live devs (number, slug, state), then **Worktrees kept** with uncommitted and unmerged ones.
  **Cancel** leaves everything running. **Exit Director** (filled in the danger color) stops this project's devs and lead,
  ends polling and closes its panes. A warning toast lists failures. After reopening the same space
  and folder, **Start lead** tries the saved session with the same engine and account.
- **I'm away** and **Exit** (`dialogs.js`) share `dialogFrame`: a 44 px title, a body as tall as its content up to most of the window, and a
  52 px foot with one line and the buttons. They are 480 and 440 px wide: open them without a `height`, so Herdr fits the dialog to them.
  Settings and these two open with `frame: "none"` and draw their own through `dialogBox`: Herdr's frame is less round, and the corners of the page stuck out of it.
  Away has the end time, the ready tickets as 32 px check rows with **Select all**, **Devs at once**, a note, and the integration level with its icon and
  a way to Settings → Autonomy. A running mandate lists its tickets, the back page the return summary. An error stays above the foot and keeps the form.
- **Settings**: a change never restarts the lead. **Restart lead** restarts it once it has been idle for 1.5 s, resuming its
  conversation (`claude --resume` / `codex resume`) when the engine and account folder are unchanged, else starting a new one.
  Devs take new settings at their next start.
- **Director icon in tabs** in Settings starts off. Choose **Turn on**, check the active layout’s name and
  **Confirm switch** to use a copy across the window. It keeps your options and clicks and adds the D
  to the Director tab, including overflow, and Director pane strips. **Tabs only** keeps a
  customised pane header. An incompatible tab renderer blocks the switch. This change is independent
  of **Reset the layout**. Use **Refresh** and confirm to pick up later edits to the original.
  **Turn off** switches back. If the original is gone, **Turn off to main** returns to Herdr’s default.
  Director keeps edited copies and stops automatic replacement.
  The bar offers the logo once per computer (`offer.js`), as its last and calm notice, never without a click: **Add the logo** is
  the confirmation, **No thanks** ends it. It waits until a lead has run for a minute, and for Overview without a build, a loading
  screen or an away mandate. It shows only when `layout.py status` says that it can work. A failure says so and opens Settings.
- **Add-ons** in Settings start off. **Power button** adds an on/off sign to a copy of Herdr's own left sidebar, in the same copied layout as the icon. Its dialog (`power.js`)
  always asks: **Close all tabs and quit**, **Quit only** (has the keyboard) or **Cancel**. A sidebar of the person is not changed: **Quit Herdr** is in the command menu.
  **Groups in the sidebar** (`side.js`) shows the spaces of one group at a time, and the agents of all, in place of the two lists of Herdr. The person gives each group a name, a color and folders.
- **Open Director with each project** (`startup.js`) starts off. The bar offers it once, a minute after the logo is answered. A window of Herdr that draws nothing, with
  the mod's part `startup`, then opens the Director tab once for each space with a Git project. The bar says when Director had to put that window back, or why it could not.
- **Side panel** toggles the right column (remembered per project). Closing its pane by hand also hides it.
  **Reset the layout** recreates missing panes and resets the sizes. A large change in window width or height resets
  the sizes automatically once the window settles. Dragging pane borders leaves your adjustments in place.
- **Board** opens the Kanban in its own Herdr tab in the same space. Click again to select that tab.
  It follows the same project as the side panel, waiting for you to save or cancel any open edit before switching.
  Closing Board leaves the Director icon layout intact.
- **Side panel → Files**: pick a worktree in the menu to show it. Files remembers the selection per folder
  and checks it against the next successful Git worktree listing. Click a file to open it in the editor.
  **All** shows the tree immediately. As Git reports ignored files and folders, their names and folder
  arrows dim. Hover for **Ignored by Git**. Everything inside an ignored folder also dims. Tracked files
  keep their usual colors even if they match an ignore rule. The tree refreshes these results per folder.
  Click **+** beside **All** and type a relative path, with or without an extension. In **All** the field
  starts in the selected folder. Otherwise it starts at the worktree root. The tooltip names the worktree,
  and both the tooltip and the field warn when a dev is working there. Enter creates missing folders and
  an empty file, selects it in **All** and opens it in the editor. Esc or leaving the field cancels.
  Absolute paths, `..`, `.git`, empty names and trailing slashes are refused. Creation skips symbolic links
  and never overwrites an existing file. **Already exists** offers **Open** for a regular file.
  Git is polled every 10 s and on folder changes, the ticket files every 2 s. While files keep changing, scans
  leave at least 2 s between them, and one more always follows the last change.
- **Editor**: Ctrl+S saves, Ctrl+F finds (Enter / Shift+Enter, F3 / Shift+F3, `Aa` = match case), Ctrl+G goes
  to `42` or `42:7`, Esc closes the bar. Tab inserts a tab character in Makefiles, Go files and files already
  indented only with tabs, and spaces elsewhere. A file changed on disk reloads silently, or shows **Reload (discard my
  changes)** / **Overwrite with my version** when you have edits. If the file is deleted on disk, a line says so
  and **Save** creates it again. Saving an unmodified file writes nothing. When another file waits
  behind unsaved changes, any save opens it.
  Save writes through a symbolic link and keeps the file's mode, extended attributes and CRLF line endings. It
  warns before replacing a read-only file or separating hard links. Text that is not UTF-8 is refused. Files over 1 MB and binary files are refused.
- **Tickets**. A click or **Enter** opens a ticket in place of the Board, **Space** as a 440 px sheet over it. In the side panel
  it replaces the list. The three are one view, `ticket-page.js`: `ticketPage` for the page, `ticketSheet` for the two narrow ones.
  From 900 px the properties are a column of `size.properties` at the right, below that they are buttons under the title.
  - There is no Save button. A property is saved from its menu, the title and the description when their field is left or with
    **⌘Enter**. **Esc** leaves an edit without saving it. An empty title is refused. Every write goes through `changeTickets`, with
    the ticket the user saw when the edit began: if someone changed the same text meanwhile, nothing is written, the message names
    them and the page keeps the text under **Edit again · Discard**.
  - A comment is written at the bottom and kept with its ticket until it is sent, even when the page closes. So is an open edit: the
    ticket then offers it under **Edit again · Discard**. `blocked` and `canceled` ask why first, and
    closing a ticket with a live dev asks for a yes.
  - **Activity** merges the history and the comments, the oldest first. The same property changed again by the same person within
    5 minutes is one line, and none if it is back where it was. The last 20 lines show, **Show N earlier** adds the rest.
  - Above it, one line per thing that needs attention: a question, a report, failed checks, why it is blocked, a dead dependency.
  - **New ticket** (`new-ticket.js`) is a dialog on the Board, an overlay with the same dialog over every other page (`initNewTicket`), and the whole view in the side panel. It starts with **Dev** and
    `backlog` (no lead notification), then what the filters and the column say. **Now** moves it to `todo`. A `blocked` or `canceled`
    ticket takes its description as the reason. **Esc** keeps the text for the project, and the next one offers it in any of the three
    (Herdr gives each dialog a `localStorage` of its own, so it is a private file: see CONTRACT).
  - While something is typed there, `form` is set: the project cannot change under it and another request is refused with a notice.
  - **Pause** rechecks the dev's address and identity after saving before attempting an interrupt.
    **Resume** asks the lead to continue. **Force now** asks the lead to do the ticket first and is
    hidden on `NOW` tickets.
  - Queued actions reach the lead as one terminal line once it has been idle for 1.5 s. **queued**
    marks a request waiting for the lead. On an unpaused Dev ticket in `doing`, **dev starting**
    blinks for up to two minutes after assigning the slug, until the terminal appears. Comments
    leave the deadline unchanged. **dev stopped** appears at expiry or as soon as a previously
    seen terminal disappears, even with a request still queued. Requests imported with the project files are never
    delivered. Only Lead and Dev tickets show `not sent` for these requests.

## Built from

For the guided upgrade and manual recovery steps, see [the upgrade guide](docs/UPGRADING.md).
Director checks project availability before building the layout, opening Files or delivering events.
Only `Director: ` messages are sent. Preserved historical instructions can contain outdated commands.

### Mod and tools


The mod folder is `mods/director/` and is self-contained for the mod itself: its tools in `mods/director/bin/` are
Python scripts called by absolute path (`python3 <appHome>/mods/director/bin/<tool>`), the lead gets that `bin/`
first on its PATH, and `mods/director/lead/` holds `LEAD.md`, its chapters (`ISSUES.md`, `AWAY.md`…), `claude-lead-prompt.md` and
`codex-lead-prompt.md`. A full install also needs `./install.sh` from the repository (see Watch out).

- **Tab structure**: the mod builds its own tab with `pane.split` / `pane.swap` / `pane.resize` / `pane.rename`
  from the bar pane, and recognises its panes by name (`Tech lead`, `Dev team`, `Inspector`, including legacy titles)
  or, for the two terminals, by a unique marker passed as `bash -c`'s `$0`.
- **Mod copies**, told apart by `props`: `{}` launcher (palette / New tab, opens or selects the real tab then
  closes itself); `{space, folder}` main (the bar, the pages under it, the layout, the 4 s status poll, ticket delivery);
  `{…, part: "head", slot: "lead" | "feed"}` the two headers; `{…, part: "settings"}` the dialog;
  `{…, part: "files"}` the side panel (`files.js`, `tickets.js`, Git parsers in `gitstat.js`);
  `{…, part: "board"}` a Director Board tab kept from an earlier version: it hands its page to the bar and closes;
  `agents.js` draws the Add agent pages inside Settings, and `local.js` the page of the local model;
  `connections.js` draws Settings' Connections page: the list, the forms (built only from `director-connect providers`)
  and the servers found on this computer. It never stores or shows a secret;
  `{…, part: "editor", file, root}` the editor window (`editor.js`). `terms.js` holds each engine's words and the plan usage wording.
- **One file per screen**: `main.js` keeps the start, the project, the panes and layout, the lead's launch, events, and
  reading and saving settings. `shell.js` draws the bar and its menus, `overview.js` the headers and the dev rows,
  `brief.js` the Brief, `pins.js` the pinned exchanges, `notes.js` the notes of a dev (side panel and dialog),
  `settings.js` Settings and the Changelog, `dialogs.js` the I'm away and Exit dialogs. `common.js` holds what they
  share. For tickets, `tickets.js` reads them and draws the side panel, `ticket-board.js` the Board and List, `ticket-toolbar.js` the top of their page, `ticket-actions.js` what one can do to a ticket, `ticket-page.js` the open ticket, `ticket-request.js` its pull request or issue, `new-ticket.js` a new one, `ticket-model.js`
  reads the board and saves one property at a time (`changeTickets`: shown at once, conditional, one toast with Undo), and
  `ticket-filters.js` says which tickets a view shows and in what order. A screen's functions take the view first (`renderBar(view, t, cx)`) and never import
  `main.js`. The class keeps a one-line method only when a test or another part calls it. A page needs
  its name in `boardPages` (`director.js`), a line in `appPages` (`commands.js`) and its content in `renderPage()`
  (`main.js`). A section of Settings goes in `SECTIONS` and `PAGES` (`settings.js`).
- **`mod.json`**: `place: "none"`, one palette entry → `tab.new {mod: "director", name: "Director"}`.
- **herdr functions**: `exec`, `hc`, `run`, `panes`, `spaces`, `terminals`, `focused`, `props`, `theme`,
  `readTextFile`, `writeTextFile` (expected-text guarded), `watchFolder`, `shared` / `setShared`,
  `openOverlay` / `closeOverlay`, `nextCommand`, `localStorage`.
- **Commands**: `tab.new`, `tab.select`, `tab.close`, `pane.split`, `pane.swap`, `pane.resize`, `pane.rename`,
  `pane.focus`, `pane.zoom`, `pane.close`, `terminal.show`.
- **Programs it runs**: `python3` (its tools: `director-status` for the headers, `director-accounts` for the
  Account lists, `director-issue` for opt-in public reports, `director-statusline` as Claude Code's
  status line, `director-ticket` for the Tickets view, `director-team` for the Team page, `director-chat` for the Chat page, `director-agents` for the
  agents to add),
  `git` (read-only), `sh`, `grep`, `test`, `mkdir`, `mktemp`, `bash`, `hc send` / `hc keys` / `hc interrupt` /
  `hc get`, and `claude` or `codex` in the lead pane. The lead itself runs `director-dev` (starts devs as
  herdr-core terminals without a pane, labelled `director.role=dev`, `director.task`, `director.engine`,
  `director.lead`, `director.project`), `director-ticket`, `director-restart-lead` and, for GitHub issues,
  `director-github`.
- **Files it reads and writes**: `<appHome>/data/director/` (`config.json`, `state.json`, `install.json`,
  `auto-issue.json`, `issue-queue.json`, `leads.json`, `restart.json`, `restart-<terminal>.json`, `ticket-queue.json`, `agents.json`, `chat/`, `team/`
  with the pictures, `acp/` with the added agents and their downloads), the project's
  `.director/` (`tickets.json`, `learned.md`, `github.json`, `runs/`,
  `worktrees/`), project files through the editor, and `~/.claude*` / `~/.codex*` (session status, usage,
  account email; tokens are never read out), `~/.gemini/antigravity-cli/` (read only: `settings.json`'s model and
  its logs' sign-in line), and caches `agy models` / `agy usage` in `~/.cache/director/`.
- **Art**: `brand/Director-mono.svg` (loader), its small drawings `-16` (bar, small loader) and `-14` (tab, pane headers),
  `brand/Director.svg` (notices), `brand/Director-icon.svg` (New tab, Agents list).
- **Keys**: the section `"mod:director": {"ctrl-s": "director.save", "ctrl-f": "director.find", "ctrl-g":
  "director.goto", "f3": "director.find-next", "shift-f3": "director.find-prev"}`.

## Watch out

- **Tell the person before adding it**: it runs programs (`exec`, `hc`: Python tools, Git, the agents, typing
  into terminals), reads and writes files outside its folder (the project, `~/.claude*`, `~/.codex*`,
  `data/director/`; it only reads `~/.gemini/antigravity-cli/`), and starts agents with no approvals and no sandbox
  by default (Settings can switch each role to the engine's default approvals). It checks for updates.
  Antigravity’s `agy models` and `agy usage` contact Google. Opening the list of agents to add reads the public ACP
  registry. Adding one downloads and runs its publisher's code, now and at each update.
  Follow GitHub CI uses `gh` to read checks. When asked to handle GitHub issues, the lead uses
  `gh` to post AI-labelled replies from the user's account. Auto issue uses `gh` to publish public reports from the
  user’s GitHub account only for projects they enable.
- **Everything the installer writes** is listed in `data/director/install.json`. `herdr-director uninstall` removes it if unchanged.
- **Requirements**: `git`, `python3` ≥ 3.9, Claude Code and/or the Codex CLI (both roles may use the same engine),
  and `hc` (installed with Herdr). The installer checks them before it changes anything;
  the bar names a missing Director tool or a `python3` that cannot run.
- **First Claude lead launch.** When Claude Code asks whether you trust the project folder, Herdr shows
  **Needs you** in the lead terminal’s header. Choose **Yes, I trust this folder** only if you trust the project.
  The default **No, exit** quits the lead. Click **Start lead** to try again.
- **Platforms**: macOS and Linux (`director-status` falls back to `ps` on macOS where Linux reads `/proc`).
  Windows only through WSL, untested. **Local spaces only**: remote spaces are refused.
- **Keep the folder name `mods/director/`.** Tool paths and the icon in `programs.json` depend on it.
- **Layout rules learnt the hard way**. One pane action per timer turn. `pane.resize` moves the *nearest* border,
  so sizing moves the bar's bottom edge, the lead and feed terminals' top edges, the side panel's left edge
  and the lead's right edge. Setup splits missing panes off a neighbour and swaps them into place as needed.
  It waits for the active tab and a visible window (`window()?.visible` must not be `false`). Automatic sizing
  also waits for a complete, unzoomed layout and any build to finish. It checks GPUI's window viewport against
  the size the panes were last set for, kept in `localStorage` as `director.sized`, so a tab reopened at another
  zoom or window size is sized again. In the same window, or without a saved size, dragged panes stay. A change
  of at least 120 px on either axis or a change to the host zoom triggers another pass after 600 ms without a
  change.
  The layout stamp in `localStorage` is `director-9`.
  Changing the stamp in the mod reapplies the layout.
- **After a core restart** (reboot, `hc server stop`, crash), Herdr relaunches the lead and feed terminals as
  plain shells and their argv loses Director's split marker. Director finds them again through the
  `director.marker` core label it writes on its own terminals, and starts the lead once in the restarted lead
  shell. Panes made by a version without the label still show "Unverified panes" after a restart. Close them
  or use **Reset the layout** to create new ones.
- **Codex needs `--no-daemon` and the inline TUI** (`-c tui.alternate_screen="never"`) inside Herdr: Director adds
  both to every Codex it starts.
- **Usage limits**: a Claude session not started by Director shows `limits: n/a` until restarted from Director.
- **Multiple account devs** are off by default and carry a terms-of-service warning in Settings.

## Done when

- `herdr-app check mods/director` passes and the installer finishes with `data/director/install.json` written.
- Palette → **Director** opens one tab per space; opening it again selects the same tab.
- The bar, both headers, the lead terminal, the Devs list and the side panel appear; the lead pane starts the
  chosen engine and its header fills (model, access, context) within a few seconds.
- `director-dev run demo --cwd <worktree> --file brief.md --task Demo` from the lead shows a Demo card with a
  working signal; clicking it shows the dev's terminal; **← Devs** returns to the list.
- **Autonomy** changes the integration level in the bar, Settings and **I'm away** without restarting the lead.
- **Autonomy** saves individual choices and all three presets for this project without restarting the lead.
- **Team** creates a ready team in one click. Saving a teammate, moving one and dropping a picture on theirs all show
  at once. Empty choices read **Same as Settings** with today's value, and agents not allowed in Settings cannot be chosen.
  Without a team, dev cards, headers and tickets look as before.
- **I'm away** and **Exit**: `scripts/ui-sandbox open away --state new|active|back|empty|none|no-lead` and `open exit [--devs N] [--clean] [--details]` show each
  state with demo data. They start and stop nothing.
- **Workflows**: `scripts/ui-sandbox open workflows` shows every state against a stand-in (`--n8n STATE`, `--flow ID`, `--run`,
  `--clash`), and `--real` the page in Director with the project's own `director-workflow`. `--flow wBig --drag` measures a drag on 60 steps.
  The drawing is its own view (`canvas.js`): a drag redraws only it. It never calls the page directly, because a notify only wakes
  the view whose handler runs. It gives the page a job with `part.act()`, and the page redraws both with `part.redraw()`.
- **Swap lead and devs**, then **Swap and restart the lead**, swaps the roles in the headers and restarts the lead.
- Files lists a changed file with `+`/`−` counts; clicking it opens the editor; Ctrl+S saves it.
- **+ New** in Tickets delivers `Director: the user added T-n: "…"` to the idle lead.
- `python3 -m pytest -q -n auto tests` and `node --test tests/*.mjs` pass in the repository.
