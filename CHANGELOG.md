# Changelog

Every push to main bumps the patch version; entries come from commit subjects.

## [0.1.95] - 2027-01-02

The Discord bot no longer leaves people waiting without a word, and closes a thread when the request is resolved.

### People hear from the bot at once

- In **Talk** and **Talk and work**, the bot writes that it has the request when your team is busy, in English or French. Code writes it, without using your plan (1f604f1, f45b6f5, 1b07a66)
- It says when a ticket is made, and sends one reminder if nobody answered after 30 minutes (e84c7a6)
- **Says when it has a request** and **Marks progress with emojis** are two switches, under **More** on the page of the connection (45b4e27)
- The dot and a short line under the bot's name show when your team is busy or very busy. `status` says it too (7992b07, 43f4bef, 03e8247, fd7bc7b)
- No message leaves after the answer, in an archived thread, or for a request that the person took back (6db69a9, 1e05eca)

### Simple questions get a quick answer

- Your lead hears of a message while it works, answers what is short, then goes back to your work. Restart the lead once for this (44f4ae9, 21abe82, 8647746, d0435c4)
- A clear question reaches the lead sooner, and a slow connection no longer holds up the others (5753bfa)

### Threads

- The bot can close a thread it opened, together with its answer or after a last thank you. It needs no new permission (062c4e7, cc929aa)
- Write in the closed thread to come back: the same conversation goes on (626a8d9)
- A message written while the thread closes is not missed, and an interrupted answer is not sent twice (9831309)
- A new bot does not take over the threads of the former one (96f6390)

## [0.1.94] - 2027-01-01

Test a workflow before it runs, keep your computer awake until the time you choose, and remove Director without losing unfinished work.

### Tickets and reports

- **Pause**, **Cancel ticket** and **Stop** also hold or end the commands a dev left in the background, at once. What several devs share goes on (7cc520f, b97b880, 4391f33)
- A brief is never sent twice after an interruption: the lead checks the dev first (eef8e38)
- Right-click a ticket in the Inspector to change it (26aa6e8)
- A Markdown report opens as a page to read, with its tables, code and pictures (9acaf6d)
- **Files** opens a dev's copy through a folder link, and says when a dev needs a first commit (41f7d28, 9090ffb)

### Nothing lost

- A dev's copy is removed only when its work has arrived. Your own ignored files are set apart, and the ticket says where (d4c85df, d80be1e, 50d1c4b)
- Each editor window keeps its own draft, and what you staged stays when a merge is undone (57fb014, a3ec60c)

### Workflows and time away

- **Test** shows what each step of a workflow would do, and nothing real happens (d4ee62d, eeec99f)
- A timer keeps your computer awake for **I'm away** or your workflows, until the time you choose. It is off at first (f7fb1a5)
- An absence that is over stays over, even if the disk is full or the clock goes back (a3d1bbc)
- **Test** stays beside **Run** in a narrow tab, and the history keeps updating when n8n is slow (28bebf4, 1a63fec)
- **I'm away** and the list of shortcuts work with the keyboard alone (88d6919, 8289d1c)

### Devs and models

- A dev waits when your computer is low on memory, and your lead is told when there is room (4f88947, f079da1)
- **Local model** shows if the model runs on your graphics card, your processor or both (4f88947)
- The use of your Codex plan is right after an early reset, and an old number shows its age (5701da8)
- A plan limit counts for six hours when Director chooses an agent or warns you (71e0cd1)
- With only Claude Code or only Codex, a new project works with nothing to change (b09ded7)
- An idle tab runs fewer commands (7cd93c9)

### Decisions, messages and requests

- **Decisions** says when a yes lets the lead push, and finds an answer by its note (c125f19, 01aeeb2)
- The lead is told when the checks of a blocked merge pass, and why GitHub or GitLab is not followed (39f33fd, 97877eb)
- Telegram messages arrive after a quiet week, and a chat reminder never comes without its message (70625ac, 2ac17d0)

### Updates

- **Update** installs the release you saw, and nothing newer. `doctor` says when an update did not finish (fda11fa, c209f87, 8904e37)

### Removal

- **Remove Director** lists all it put on your computer and the space it takes. Keep your data, or remove everything. Unfinished work is set apart (7f0998e, b5fd7d3, b423ab7, c671894)

### Guides

- New short videos, with one for A2A (6d28868)

## [0.1.93] - 2026-12-31

One line for your agent installs Director from Herdr, the guides are easier to read, and the files of each release are signed.

### Install

- Give the line of Herdr's gallery to your agent, and it runs Director's installer: you get updates, uninstall and the commands (a02b198)
- If only Director's files were copied, the install line now adds what is missing and keeps the copy (a02b198)

### Guides

- The README shows in one table what Director can do (e364a4a)
- The guides are easier to read, name everything that uses the network, and say that only Discord was tried with a real account (99271bd, 18fd54d)
- New pictures of **Settings** and **I'm away** (8545d3f)

### Security

- [SECURITY.md](SECURITY.md) says how to report a problem in private (b0ab0b2)
- GitHub signs the files of each release. [How to check one](docs/updating.md#check-a-file-before-you-install-it) (e3a2e4e, 4780229)
- Each push to the repository is checked for faults and secrets, and Claude can review it (e3a2e4e, f86a642)

### Corrections

- Director answers at once when an added agent asks to run a long Git command (6f3c046)
- Names with several dots or addresses stay right in **Local model** and **Agents** (c4d4366)

## [0.1.92] - 2026-12-31

Your Discord bot reads and sends pictures, reads forwards, and wakes your lead less often. Merges, pauses and answers hold in more cases.

### Your bot on Discord

- Your lead reads forwarded messages, opens pictures and text files, and can look at the messages above a question (b242dd5)
- Your lead can add up to four pictures of the project to a reply. You see each one before **Send**, unless you choose otherwise under **Images** (9cd9caf, 5695430)
- Several messages in a row are one request: your lead is told once, after a **Quiet time** that you choose (b868610, 656ecc4)
- A mention with `help` or `status` alone is answered by Director, without your lead (b868610, a1592c7)
- When somebody edits a question, the reply to the old words does not leave (71bdbda)
- What somebody sends right after a request stays with it, and your lead can close a finished thread (eac67a7, 9cd9caf)
- Questions and drafts wait for seven days, and the tokens of your bots stay out of the copies of the devs (bf52c7c)
- Did you invite your bot with an earlier version? Give **Attach Files** to its role, or turn **Images** off (3c80fd5)
- Remove somebody from the list of your bot, and the others still get their answer (ee864b3)
- On Telegram, a forwarded message never counts as a request of the person who forwards it (09eb642)
- The bot refuses a picture that moves, and any text with the path of your project or home folder (41996f0)

### Your lead and your tickets

- A comment no longer hides the request before it: a cancel, a pause, a close or an approval reaches your lead (529c103)
- Nothing is sent to a dev whose tickets are all paused, canceled or in the backlog (529c103)
- Your lead is no longer woken for a dev that it stopped or a round that it already reviewed, and a new lead reads only what still waits (529c103)
- A message of yours keeps waiting until your lead reads it, and wakes it only once (7c85c5a, 954a23b)
- A **Not yet** to a merge, and the checks of a task, hold when another agent becomes the lead (f996032)
- Nothing is merged or sent once your away time has ended, also when the clock is set back (9ca257c)
- A dev's copy keeps its base branch and is never removed under a dev that works there (6922fb7)
- A full disk no longer leaves half a conversation, and a slow dev gets its brief once (b0644b1)

### Pull requests, workflows and local models

- Somebody's pull request is approved or merged only when its checks pass, checked once more at the last moment (f80def9, 1b97902)
- An answer goes only to the step of a workflow that waits for it (b469065, cd7b822, 32f9067)
- Two leads that save the same workflow at once keep both changes, and a retry that n8n refused says so (71774dc, a523937)
- **Cancel** during a change of local model brings the previous one back (3a3df77)
- Plan usage follows the account that is signed in, also after a change of account (3a3df77)

### Install, update and uninstall

- The install line only installs a release that is on GitHub, and never overwrites a file of yours (60aa389, 4e7447d, b2b82b6)
- Uninstall keeps what it removed for a day, so an edit that you save late is not lost (93497cb, a1257ae)
- The upgrade from the earlier name installs the `herdr-director` command, and going back leaves your own branches alone (7f29a9c, fe483b2)
- An update that is refused says what to do when you changed the clone, and uninstall says where to remove n8n from (fe50be4, 13411cb)
- Private values of an MCP server and the names of your branches stay out of logs and reports (666f09f, 4e40702)

## [0.1.91] - 2026-12-31

Nothing is lost when your lead merges, and older tickets, answers and restarts stay where you look for them.

### When your lead merges

- A file saved in a dev's copy at the last moment stays, and your lead says where it is (ccda03d)
- A merge is finished only when its tests pass on the branch that has it (46b8453)
- A check added for a merge stays required until the work is merged (796355d)
- A dev that takes a name used before is reviewed like any other (8d787ef)
- A ticket that you take back or pause during the merge stays as you left it (f66f7b4)
- A ticket stays as it was when a dev cannot start on it (4aa3b95)

### Board, Decisions and Chat

- Search, **All** and **Decisions** find every closed ticket, not only the last 100, and a link opens an old one (2d5d646)
- An answer or a question that was sent no longer comes back as not sent when its tab was closed (40caac1)
- Chat says when an agent works again, and Chat and Team try again after a failed read (b7f5955, d900259)
- With **Create more**, the label of the group stays, and each ticket is confirmed (c689098)
- An import in Team says why a teammate was left out (aa42d72)

### Also corrected

- **Restart lead** waits up to 30 minutes for the lead to be idle, and you can cancel it (464124a)
- In a Git submodule, Files opens and creates files in the right folder (371ec07)
- A variable without a value can be removed from an MCP connection (b8f1096)
- A workflow refuses a number such as `1,000` that can be read in two ways, and takes one file at a time (a5c1c02)
- Your lead wakes in a project with thousands of ready tickets (051d338)
- The time a question waited is no longer counted as work of the dev (da494ae)

## [0.1.90] - 2026-12-30

Your lead can answer on Discord, Slack and Telegram, with the rights you choose. Settings are in clear groups, the logo is sharp on every screen, and Director asks less of your computer.

### A2A: your lead answers outside

- A new **A2A** page connects a bot of Discord, Slack or Telegram. You choose its channels, who your lead answers, and one mode: **Read only**, **You check**, **Talk**, or **Talk and work** (b1e3555, 87ee97d)
- A new connection starts with **You check**: nothing leaves before you press **Send**. A reply that is out of date never leaves (0dfd6e6, 787b60d)
- Looking for messages uses no model. Your lead wakes only for a message that your rules accept (5c39895, bdc8444)
- Each connection keeps its conversations, with a search, and says why a message was not taken (87ee97d)
- Removing a connection also deletes its conversations from your computer (88a1789)
- Only people you pick can ask for a change. It becomes a ticket, and your **Decisions** and **Integration** still apply (9125c81)
- Your lead can follow the rules pinned in a Discord channel, once you accept their exact text. You can also say no: the page asks again only if the text changes (88a1789, 0131350)
- Several teams can share one Discord channel: the first free one takes each request and answers in its thread (1cc3c32)
- A Discord bot shows as online while Director is open. Its private messages are never read (724eb6d, 0131350)
- A reply with a password of the project, a key or a path of your computer is refused, and a dev's copy does not get the token of the bot (bd69583, a5dd605, 454c787)
- [The guide](https://leok.dev/director/docs/a2a) goes from no bot to the first answer, or your lead sets it up with you (856cba4, 1606c39)

### Settings and the sidebar

- **Settings** has five groups, each with a line that says what is in it, and a search (47f62ec, f5e7d9b)
- New **Add-ons**, off at first: a power button that quits Herdr, and groups for the spaces and agents of the left sidebar (0816f42, 926b6f1)
- **Plan usage** says when an agent is signed out, and gives the command to sign in (c9aaa91)
- Escape closes one thing at a time, and Tab brings the control it reaches into view (eedd281, fbe35b6, c8a2b45)

### Lighter and sharper

- The logo is sharp at small sizes, on a screen at scale 1 too (a6a480f, bc599d0)
- Director uses less of the processor: its commands, the Workflows, Team, Agents and Local model pages, and its checks at rest (27055db, e0c0945, aeae3dc, 0f70b79, d2e19d5)
- The Board and Chat answer sooner (ae8b6fc)

### Corrected

- A dev starts when its agent was installed with mise or nvm (6612f50)
- You can ask and answer a question in Chat again on Python 3.9 to 3.11 (780bab1)
- On Fedora, the picture you give a teammate is no longer deleted at once (82a7c8e)
- What you type in Team and Chat comes back when you return to it (9daf012)
- A message to somebody else no longer closes the question that waits for you (aa847f1)
- A workflow with an odd trigger no longer hides the others, and a step renamed twice keeps its links (50f37b7, b106180)
- After the clock is set back, a click on a dev works at once (5d357ec)
- An empty `HERDR_APP_HOME` no longer puts a dev's private notes in the project (a3b2359)

## [0.1.89] - 2026-12-27

Claude Code and Codex read all of Director together, then each checked the corrections of the other. Your text, your files and your answers are safer, and the screens say each thing once.

### Your text and your files

- What you type stays while something is sent, when a save fails, and when you close a conversation: notes, messages, answers, workflows, teammates (f7d2af4, 825f038, ffbdb1e, 16cc3fb, 0ffc446, 225227f, d4a18a1)
- Merging a dev's work, or undoing that merge, never replaces a file of yours that Git ignores (5a0b016, 2d6b59b)
- Commits and stashes that only a submodule has are not lost when a dev's copy is closed (5a0b016, 273ec94)
- **Undo** and drag on the Board no longer lose the finished steps of a ticket, nor a change made elsewhere (17a7bec, 01ade3b)
- **I'm away** keeps your note and your choices when a ticket changed before you press **Start** (3b0c0bd, 302d865)
- Update asks before it drops a message typed in **Brief** (cbe2004, 290c0e4)

### Your permissions

- **Ask first** also holds when your own command for Codex or Claude Code lets it act alone, for the lead and the devs (ef3c40f, 36d88f5)
- A choice in **Open Director with this project** no longer brings back the default agents and permissions of a project opened through a link (2264894, 6c1f7f1, 249ac22, fe26640)
- Outside Git, a slow first check no longer skips **Start anyway** (3f50ce7)
- Your yes to a pull request counts for the repository and the branch that the question names. The lead never approves one on which the project's checks did not run (8bfb64a, bcd89e3)
- An added agent needs a deliberate choice from you for a lasting permission (ad2fc6b)
- A new key is never sent to the old server, and more answers of services hide your keys (7f86b69, 33e124d, 1694d9f)

### Simpler screens

- **Chat**: icons line up, a quiet conversation takes one line, and the time is written once (8666a0f, 3260d7d)
- **Board**: cards show less, the step number stays readable, and columns do not move while they load (979d9db, 0b8f599)
- **Overview**: the time since the start and the context are in the tooltip. From 85%, the context stays on the row (616e22b)
- **Decisions** gives the number of open questions once (3f91e53)
- **Settings** says less, and hides a choice that you cannot make yet (5a2c06b)
- **Add agent** shows first the agents you can add (21ae87e)
- **Workflows** sits in the middle of a wide window (992c848)
- A ticket shows both estimates and its full branch name, in line with the rest (7cfbf8a, 5595fcd)
- After **Add note**, the cursor is back in the field for the next one (521b15a)
- A narrow bar gives the number of all notices (bd1b796)

### Corrected

- Pages stayed on **Loading…** when a very busy computer cut the opening of Director short (4057e01, 5580768)
- **Restart lead** did not finish when you opened another tab (cbe2004)
- The plan usage could go back to an old figure after an early reset, or between two Codex sessions (a6e72c9, 7a8fd78)
- A ticket that you pause or cancel while its dev starts was still sent to it (94194c9)
- The time and the steps of a ticket stay right through waits, pauses and new rounds (68695bf)
- With **Branches**, a ticket opened again after its branch was merged could not start (b1feded)
- A local model could stop under a dev, after an update or when the clock changed (5d5d61c, 2ae7729, aa061dd, 03ca499)
- After a switch to another n8n, an answer could go to the wrong run (45678f6, fb6ca84)
- On GitHub, a pull request that only renames a file asked for your yes each time (ba61e64)
- A dev's ticket was not always updated on a very busy computer (24a0598)

## [0.1.88] - 2026-12-27

- Homebrew's update no longer fails when two of them come at the same time (8f6c359)
- The UI sandbox shows a saved change of Director within a few seconds (5d8d49b)
- The top of the README and the page for a new issue lead to the Discord server (d377ee5)
- The README and the guides say where to ask a question: the Discord server (156d339)

## [0.1.87] - 2026-12-27

Your agents talk like a team in **Chat**: they ask, agree, disagree and vote, and you see who waits for whom. A ticket says which step it is at and how much time is left.

### Chat

- Agents and you can mark a message: agree, disagree with a reason, done, or read. A mark wakes nobody, except the author when somebody disagrees (c494240, ea9956b)
- Ask one person, several, or anyone who knows. A question shows who it waits for, until its answer (c494240, 797be2e)
- Make a poll. Its result is an opinion and approves nothing (c494240, ea9956b)
- The list has four groups: **Needs you**, **Waiting for an answer**, **Talking** and **Settled**. A settled conversation starts with what was decided (ea9956b)
- A long message starts with one plain sentence. The rest is under **Show details** (c494240, e43b37b)
- An agent that knows the answer gives it, even if the question is not part of its task. When no dev knows, the lead is asked (0cadeef)
- We read real conversations between Claude Code and Codex, and corrected what went wrong. No agent has made a poll by itself yet (6a5f938, e9b8b48)

### How long a ticket takes

- The lead gives each ticket a size. The time comes from the last 30 finished tickets of that size in your project, as a range where 8 of 10 fell (dad72b7)
- The percent comes from 3 to 7 steps that the dev ends one by one, no longer from what the dev feels. Only a finished ticket is at 100% (dad72b7, f7b182c)
- Cards, tickets and **Overview** show the step and the time left. When the work takes longer, the new time stands next to the first one (aa1d39b)
- The lead is asked to look at a dev that takes one and a half times its estimate, and once more at two and a half times (f7b182c, 54abe9c)
- On 253 finished tickets of our own, 70% fall in the range. The ranges are wide at the start (dad72b7)

### Corrected

- With Claude Code 2.1.358, a dev in a new repository stopped at the question about trust. It starts by itself again (835ae7e)
- A dev whose Claude Code shows a pet was not woken for its notes and messages (5d22c60)
- After an update, an event that the open screen does not know no longer holds the others (54abe9c)

## [0.1.86] - 2026-12-27

The lead can follow your pull requests and issues on GitHub and GitLab. Copy a message, and Director pins its exchange.

### Pull requests and issues

- With **Open PR/MR**, choose when a request opens: as a draft from the start, or once the work is finished (cabdef3, 5e569df)
- The lead follows the requests it opened: it answers the comments, corrects on the same branch and says when the checks fail. It never merges one without your yes (5e569df, cc40f43)
- Two switches, off at first, let it handle the pull requests of other people and new issues. It then writes in public from your account. It asks you what to do with each request, in **Decisions** (cabdef3, 5e569df)
- A ticket shows its pull request or its issue, with its state. A click opens it (078c13b)
- In a project without any checks, only your answer accepts somebody else's request, and the question says so (21db993)
- If `gh` or `glab` is missing or signed out, **Settings** and the bar say so, with the command to run (02eb5c0)
- We have not tried this from start to end on a real project yet. Read the first answers yourself (cc40f43)

### Pins

- Copy a message of the lead's terminal, or a part of it, then choose **⋯ → Pin copied message**. If several exchanges have this text, you choose one (656874c)
- Director reads your clipboard only at that click, and never saves its text (656874c)

### Corrected

- `git`, `gh` or `glab` started through a link, in a terminal of Director, could run without end since 0.1.85 (b2e98c6)

### Herdr's gallery

- Director's card has a picture that says what it does, in place of a screenshot too small to read (bef63db)

## [0.1.85] - 2026-12-27

What your team writes on GitHub and GitLab says that it was automated. A click on a dev in Herdr's sidebar shows its live screen.

### What your team signs

- Commits, merges, pull requests, issues, comments, reviews and releases of the lead and the devs end with a small line that names Director. Whoever reads them knows that no person wrote them (48edd6d, db1f9ce)
- Your own terminals, your Git settings and your project's Git hooks do not change, and commits of other people keep their message (48edd6d)
- After the update, use **Restart lead** once: a lead that was already open does not sign yet (db1f9ce)

### See what a dev does

- Click a dev under Director in Herdr's sidebar: its terminal shows its live screen, and nothing you type there reaches it (77bcdb6)

### A small model as lead

- An agent you added merges only after your click in **Decisions**. A yes in the conversation is not enough (d914269, 79e2ba3)
- When it wakes, Director gives it the next command, and a wrong test command can be replaced (62ca74f, d4602cf, f9b9b65)
- A small local model still does not finish the work alone: we tried one in five whole runs, and the guide says what went wrong (3341823)

## [0.1.84] - 2026-12-26

Pin an exchange with the lead, and go back to it with one click.

### Pins

- **⋯ → Pin last exchange**, or the pin beside a message in **Brief**, keeps your message with the lead's answer. A pin button in the header then lists them, newest first (ae9203c)
- A click takes the lead's terminal back to your message and selects it. When Director is not sure to find it, it opens the saved copy and says why (ae9203c)
- Pins are private to you and stay when you restart the lead. A text that may contain a password or a key is left out of the copy. For a lead on Claude Code or Codex (ae9203c)

### Corrected

- The line for mise in the guide installs Director on the day of a release too. mise waits a day by default (53977da)
- **Brief** and the pins read a message that you pasted (f2214df)

## [0.1.83] - 2026-12-26

Install Director with the tool you already use, in one line that brings Herdr too. Director also keeps free space on your disk.

### Install with mise, Homebrew, apt or dnf

- One line for each tool installs Director, then `herdr-director setup` adds it to Herdr. If you do not have Herdr, it installs it with Herdr's own installer. It asks once, first (4188ffd)
- Homebrew has its own repository, `leo-kling/tap` (a04124c)
- apt and dnf install a file of the release, for Debian, Ubuntu and Fedora. To update, you type the same line again (a04124c, 37be98f)
- When a version is out, Director shows the command of the tool you used (a04124c)
- Each release now has its files on GitHub, with their checksums (a04124c)

### Free space on your disk

- Each dev works in its own copy of your project, and builds can fill the disk. When less than 20 GB is free, Director empties the build files of the copies where nobody works, just before a dev starts. It never deletes code (3205bcc)
- **Settings → Disk → Keep free** changes the limit, and 0 turns it off. If there is still not enough room, the dev starts all the same and the bar says so (3205bcc)
- `director-dev worktree ls --size` shows what each copy takes, and `director-dev worktree clean` makes room when you ask (3205bcc)

### Also

- An agent you added as lead gets one short playbook, and a refused step answers with the right command. Not yet tried with a real model (000a681)
- `director-dev start` and `run` no longer put a dev in your main folder when it has its own copy (000a681)

## [0.1.82] - 2026-12-26

Use the agent you want. Director now installs what an agent needs, in its own folder, and other agents than Claude Code and Codex can lead.
It can also set up a model that runs on your computer, without an account.

### Add an agent without preparing anything

- **Add agent** says what will be installed, from where and how big, shows the progress, and goes on where it stopped (30607c4)
- An agent needs Node.js? Director installs its own copy, at an exact version with a checksum. Yours does not change (0a5751a)
- npm agents are installed once, without their install scripts, and start faster (0a5751a)
- Crush, Hermes, oh-my-pi and OpenClaw join the list. Agents already on your computer come first (1be3092, 2fb7081)
- The page says what must be there first, asks which model to use, and warns when OpenCode's own models run on its servers (b7cddaf)
- A new version waits a day before Director uses it. **Update now** ends the wait (2fb7081)
- Ask your lead: "I want Kimi as a dev". It shows a notice, and one click opens the right page (fe44232)

### Choose who leads

- Antigravity and the agents you add can lead. Director starts them, wakes them when a dev ends, and restarts them (6add183)
- Settings lists them under **Not tested yet**. Antigravity was tried once with the real agent, and the guide says what it did (68d1b31, 4c207eb)
- An agent you add gets a short playbook. Director runs the tests and shows it the code before it can merge (bb7507d)
- A lead that starts again says what waits for you, such as a merge (4c207eb)
- The guide says which of your instructions a lead sends to its provider, and how to stop it (4c207eb)

### A model on your computer (experimental)

- One page proposes a model for your computer, downloads it, tries it and adds its agent (96d9eba)
- It starts on demand, sleeps when idle and stops by itself (6779e30)
- We gave it five tickets on a Mac with 16 GB: four right, in 3 to 5 minutes each, and one too large that it did not do. The guide shows them (47aca95)
- It does not read your own `CLAUDE.md` or skills, and Director refuses its `git push` (47aca95)
- It is slow and good for small tasks only. The lead uses it only when you name it, and it never leads (09cd4e5, 0629dd4)

### Install with one line

- Paste one line in a terminal. It says what it will install and from where, asks once, then installs Herdr if you do not have it, and Director. If you have Herdr, it only adds Director (cbb5655)
- If it stops half-way, the same line goes on. It never touches changes you made in its folder (26abd1b)
- On a Linux where Herdr cannot start, it says why (db1912a)
- The new command `herdr-director` updates, checks, opens and removes Director (cbb5655)

### Also

- Director offers once to put its logo on its tab. One click adds it (0636bd2)
- Director can open by itself with each project, or with the ones you choose. It is off until you turn it on, in the bar or in **Settings → Startup**. At each start it checks that this still works, puts it back if Herdr lost it, and says so (7baf677)
- Settings has two groups, **This project** and **Global**. Each page says if a change applies to this project or to Director in every project (07d8037)
- The lead's header says **Auto-approve** with two arrows when the lead runs commands without asking. The red shield is gone (59586ba)

### For people who change Director

- `scripts/pinned` says which pinned programs are old, and writes a newer version with its checksums (59ebca6)
- `scripts/lead-trial` tries an agent as a lead on a throwaway project: nine checks (e9b87c1)
- The window of `scripts/ui-sandbox` opens behind yours (d5b02e5)

## [0.1.81] - 2026-12-26

- Hiding the Inspector is one move, showing it takes a second, and the loading screen fits Herdr's other layouts (e5430c3)
- Director opens behind one loading screen, then shows the finished tab at once (a744250)

## [0.1.80] - 2026-12-26

Director comes with fifteen workflows ready to run in your own n8n, and each project can keep its own tools and commands with mise.
The bar shows at a glance how far your lead goes alone. The guides have a site, with a search, short videos and a page for agents:
<https://leok.dev/director/docs/>.

### Work that comes back by itself

- Pick from fifteen workflows instead of five: a morning brief, flaky tests, a failed CI, new pull requests, release notes, dead links,
  Linear issues and more. Each one says what it needs, and those ready to use come first (5171b6b)
- Adding one fills in your test command, GitHub repository, main branch and time zone when Director finds them, and shows what it wrote
- Reviews of new pull requests and issues miss none: three at a time, the oldest first (122e898)
- Build your own from five chains of steps that work: `director-workflow pieces`

### One toolbox per project

- `director-dev worktree` makes a dev's copy with the local files that Git ignores, such as `.env`, and refuses to remove one when work
  would be lost (9c9ae63)
- The lead sees the commands of your project: mise tasks, package scripts, make targets or just recipes
- A new guide says how mise keeps each project's tools apart from the rest of your computer. mise stays optional

### See what your lead may do

- The bar shows two icons that change with your choices: whether the lead may push (Local, Ask, Auto push), and how much it decides alone
  (Cautious, Product, Free, Custom). Amber means that it goes ahead without asking you (c91ffc0)
- The same icons are in the menu of the bar, Settings, I'm away and the command menu
- The bar no longer freezes on an error after a dialog that opened its menu has closed (8161f88)

### A lighter lead

- The lead reads half as much at each start, and opens a chapter when it needs one (94fddd5)
- After an update, the lead is told which chapter changed and reads only that one
- A long list of lessons opens short: the oldest show only their rule (f40213f)
- The two Claude Code skills say in one breath what they do, and start in any language (bbf4500)

### Guides you can read anywhere

- A front page that says in a minute what Director does and how to start (e3868b1)
- Six guides show the thing moving, in short silent videos (ed5e56f)
- The guides say which local files a dev receives, and what to try after a first ticket (ba99def)
- Settings ends with a table of every shortcut (986edb9)
- Getting started warns you before the first start, and the guides answer what two first readers stumbled on (136849f)

### For people who change Director

- A change cannot leave without the guide that describes it: `scripts/check-docs` names the pages and pictures to open, at each commit,
  before a push or a pull request, and on GitHub (313fc4c)
- `AGENTS.md` tells an agent where to start, and `mise run ready` runs every check

## [0.1.79] - 2026-12-26

- A shorter recipe, so Herdr's gallery can list Director again (d9c12d3)

## [0.1.78] - 2026-12-25

- A short front page, and a guide for each part of Director (09d7c10)
- Two texts say where things really are: the Inspector's way back and the project tag (510c59d)
- The notice about project events reads No sync where the bar has little room (134ea42)
- Team names the lead's agent as soon as the page opens (5ada18b)
- "Cannot check project events" is no longer cut to "Cannot…" in the bar (7b68545)
- The button that closes the Inspector stays on screen in a narrow window (6dee3f3)

## [0.1.77] - 2026-12-25

Director now opens every page under one bar, in the same tab, with a calmer look that follows Herdr's light or dark
theme. The Board, Decisions and Settings are redesigned, and three pages are new: Team for named teammates, Chat to read
what your agents say to each other, and Workflows to run n8n workflows with your team. You can also add other agents
from the public ACP registry, and Director keeps what you type through a refusal, a page change or an update.

### Moving between pages

- Open every page under the same bar, in the same tab (f4face4)
- Keep the bar in place, and give way in steps when room is short (65f11f3)
- Show the page you clicked at once: Team, Board and Decisions never flash another page (e751445)
- Add one menu, one popover and a command menu (484265b)
- One row above the lead says where you are and what needs you (038d1e6)
- Add page shortcuts, and show every component in the gallery (ca6cd4a)
- Always name the pages in the bar, and give the keyboard back for good (58d5996)
- The bar's menus give the keyboard back to the page, and Decisions counts after its word (ddc4536)
- Let a button or a menu beside a terminal leave the keyboard there (32756b0)
- The bar has the same pixels on every page, and the guides say so (54ab684)
- Tab closes a menu and gives the keyboard back (e9fd1d8)
- Menus and lists: the cursor and the checked rows stay put (855b16f)
- Close a menu whose place is gone instead of leaving the keyboard dead (11cf234)
- Let the command menu open from a pane too low to hold it (a88cdd0)
- The bar names a project folder that is gone, and the right column is always the Inspector (b518490)
- In a narrow bar, a missing project folder reads No folder (84d3f02)
- Outside Git, the bar says No Git also when an update is waiting (013cf7c)
- The bar draws when it has nothing to say (a2c0b29)
- Cmd K finds every page, ticket, setting and action (e94fee0)

### A quieter look

- Quieter colors, smaller type and neutral selection across Director (23ec603)
- Follow Herdr's own theme, light or dark, whatever the system says (1f82d03)
- Show a turning ring while an agent works instead of moving bars (4bf6d7d)
- Show each status and priority with an icon of its own shape (50ca3f0)
- Give buttons, switches, fields and settings one quiet look (2e4b655)
- Every agent icon shows in the light theme (abf96fc)
- The initials of a person can be read on every color (ff420b0)
- Leave and exit from dialogs that are as short as what they say (364ddf2)
- Give the dialogs clean round corners (28afc2e)
- Keep the dialogs inside the window at any zoom (183c511)
- Show empty pages the same way (510e736)
- Say the same thing the same way on every page (c7660ed)

### Overview and the Inspector

- Show the lead, the devs and the side panel as quiet rows (fe9d388)
- Give the lead and the devs the height that the old headers took (e803ad5)
- An empty project says what is true, once (3c67789)
- Dev team stays readable with hundreds of tickets that wait for a slot (7638ab1)
- A narrow window, a lead not started and a restart read right (0ee925d)
- Start, Restart and Swap pressed early on a page are done once the layout is ready (f20c5b4)
- Drop the last words of a dev row whole when the row is narrow (50d7d91)
- Keep titles and the Terminal switch readable in a very narrow column (7255e43)
- The right column says Inspector in Files, like everywhere else (e7380e7)

### Board and tickets

- Redesign the Board and the List, and open a ticket as a page (5512427)
- Drag a ticket to another Board column to change its status (5ca944b)
- Give tickets high, medium and low priorities, colored labels and a link to another tracker (b08691c)
- Open New ticket over the page you are on (bd23585)
- Add rows, cards and a list for thousands of tickets (bd96359)
- Prepare the Board's filters, orders, groups and one-property saves (5f59e2b)
- Let the view undo a ticket change without overwriting a later one (988feaa)
- Keep every word typed on a ticket, and every menu on its ticket (bc9e9f5)
- What you type for a ticket, a decision or a note survives a refusal and a second view (b4bf06f)
- A dialog that closes on its write no longer stops the next kept ticket (680066c)
- Send every comment, and never offer again what was sent (d0198cd)
- Tickets: one place for each menu, filter value and small fact (da130d5)
- Withdraw a pending now when the user lowers the ticket (0bd450e)
- Let the user repair a ticket that lost its title, assignee or status (8ee0a00)
- Let a ticket edited by hand be changed again (021da8a)
- Say why Start and Import have nothing to do (44ccc3c)

### Decisions

- Decisions reads like an inbox: a list, the question beside it, and the next one after each answer (2f23ad7)
- Show your questions and the lead's choices side by side on a wide Decisions page (372a471)
- Light up Decisions only when a question waits for you (e328e58)
- Decisions: never confirm, move or lose an answer by itself (f83f180)
- Remember when a question was asked (ca32c1f)
- Let a group of a list end with words, such as OK to all (ccc1b60)
- A narrow Decisions page opens on its list (19f19bb)
- Decisions: an empty question is not kept when its page closes (2830432)
- Point the lead's playbook to the Decisions tab (6789534)

### Your team

- See your team as a list of people, with a page for each one (809b61c)
- Add a Team page to give your devs a name, a role, a picture and their own agent (8dd5783)
- Add director-team to keep a project's named teammates (7fb22b0)
- Start a dev as a named teammate, from --as or from its ticket (4957e9a)
- Let the lead hand tickets to the teammates whose role fits (fada9eb)
- Give a teammate several agents and say who takes the tickets (0df7eb2)
- Choose Unique or Reusable on the Team page and see every live dev on the card (8bfbb01)
- Let a reusable teammate run several devs at once (ee1a980)
- Tell the lead about the team's rule, teammates with several agents and added agents (26a17d5)
- Tell a teammate who can still work from one who cannot in director-team list (750fffb)
- Start no new dev while the team, and so its rule for tickets, cannot be read (399e78b)
- Team: two agents of one name say which is Basic and which is ACP (078acfe)
- Leave the Team page's menus cleanly, and keep the keyboard's place on agents and teammates (299e296)
- Team: Back waits for an import on its way, like Esc (ffe992b)

### Conversations between agents

- Draw the Chat page: who talks to whom, read along, step in and close (07ea6a4)
- Let the agents of a project talk to each other (93bfcd3)
- Tell the user which messages are new in conversations they only read (842d6e1)
- Open Chat from the top row and show it in the sandbox (2dae133)
- Chat has a dot when a conversation waits for you (21818b3)
- Give Chat the look, the menus and the keys of the rest of the app (c62ebf4)
- Chat: your mention still wakes the lead when a dev writes next (227579b)
- Notes and chat reach a dev whose finished turn nobody has looked at (0179445)
- A dev that waits for the lead in the chat hands its turn back at once (2e70340)
- Agent chat: say how the answer arrives, and when a dev will not see the reminder yet (3239c56)
- Agent chat: waiting for an answer says why a dev stays silent (a62bd64)
- Agent chat: reading a silent conversation tells the lead why nobody answers (5838cd2)
- Conversations: agents that always answer stop at the limit (fefda9a)
- Conversations: one more hidden direction mark is left out of messages (ff9397d)

### Workflows and connections

- Add the Workflows tab next to Team (9dc84ab)
- See, edit and run a workflow on its own page (ed21cd8)
- Workflows: set up n8n, upload, show, edit, run and follow a workflow from the command line (388ca29)
- Lay out, edit and compare workflow graphs (bd95333)
- Open a long workflow at a size you can read, and show who does each step (76af4ba)
- Always draw the next workflow, and say on hover when one runs by itself (c68da59)
- Give Workflows the look, the menus and the keys of the rest of the app (a95e069)
- Workflows: the lead knows how to write, try and fix one, and how to use a connection (c61beed)
- Read runs, steps and setup as the real director-workflow gives them (720cf7e)
- Workflows: a dev's question holds the run, and its branch stays until the run is over (08a0ffc)
- Workflows: the lead is woken at once for a step, and once when a run leaves work to review (84c6b33)
- Workflows: canceling a run says so on the dev's ticket at once (c367a4a)
- Scheduled workflows reach the team again after a reboot (937a7f4)
- Workflows: a dev that cannot start says why, and two saves at once share one token (d989c92)
- Workflows: no run waits for ever, and nothing is left behind (f2953c7)
- Workflows and Chat: keep what you type, and say what cannot be read (0defaf1)
- Workflows: typed text also survives opening another step while saving (36a078e)
- Workflows: an n8n that never gets ready is said, with a way out (ba610d6)
- Workflows: a title from outside is data, and Start repairs n8n (4104f35)
- Workflows: errors that read as errors, and one reader for the calls (75784b3)
- Keep a finished run a success when its cleanup fails, and say why a dev stays open (5a9b5a9)
- Workflows and Team: the first screens say what they are about (cc8c25c)
- Workflows without n8n starts right under the bar (9f7c7ca)
- Workflows: an answer only reaches the step that asked for it (12b978d)
- Workflows: a call made while the bridge starts is done once (9f68148)
- Workflows: a run that starts late never shows on another workflow (d367e57)
- Workflows: what a stranger wrote stays text (835e607)
- Workflows: joined emoji and Persian words are kept whole (dd4d032)
- Workflows: a question of two dashes also reaches Python 3.9 (7b0f33c)
- See, check and turn off every outside tool in Settings (98beb2f)
- Add, check and turn off the outside tools Director can use (74dc01a)
- director-connect and director-workflow work from ~/.local/bin too (97aef63)

### More agents

- Add, check, update and remove ACP agents in Settings (322fc2b)
- List added ACP agents as dev engines and give teammates several agents (b8881de)
- Run devs on added ACP agents, choose among a teammate's agents and apply who takes the tickets (21c583a)
- Add director-agents: agents that follow the public ACP registry (7e651a9)
- Run any ACP agent in a Director terminal with director-acp (c987ce0)
- Sign in to an added agent without starting a dev (2be7c24)
- Show the model, context and cost of devs on added agents (dd75e09)
- Answer an ACP agent's questions like the native ones (555020f)
- Settings and README: what another agent needs, and which one to prefer (6be80cb)
- Say why a basic engine stays silent, and which agent to use instead (6c97384)
- Say who signs in to an agent, and how to give a ticket to a dev (3740e07)
- A refused engine names the allowed ones and the page that changes them (432aa5e)
- Say once why a first start failed, and keep long agent names inside the page (17403b2)
- Say that models show after sign-in, not that the agent has none (7bcc7ae)
- Name an added agent in the ticket tooltip and cover it in the Settings test (a3d6766)
- Never let a download block work, and tell the truth about it (f32ac93)
- An ACP dev with a saved model starts when the agent tells the choice before it answers (2da13cb)
- director-agents reads the agent registry from ~/.local/bin too (1d938bf)
- Reach sites whose root certificate Apple's bundle lacks (01aa3f4)
- List the agents with a Python that has no root certificates (424147e)

### Settings and plan usage

- Find any setting in one try, saved as soon as it changes (95b1ab8)
- List every shortcut in Settings, and drop what no page draws (008bd1b)
- Add one Autonomy form for the bar and Settings (f3fb03a)
- Settings opens with what it knows, and keeps a command typed when its page is left (9c37a4b)
- Settings: keep a change made elsewhere, and what you are typing (f124cfd)
- Show every account in Plan usage, and let the editor's Close button stop asking (50df36c)
- Show the new plan usage as soon as a provider resets a window early (1a5ad68)
- An idle Codex shows 0% once its limit has reset (c15e23a)

### The editor and Files

- Give the file editor the look of the other windows (f6a94ff)
- The editor shows the keys of the Mac, and a CI tooltip names the right page (8273a06)
- Editor opens the waiting file after any save, and Files asks Git less often (6c7aac0)
- Editor: Close stays in reach at 125 %, and a file asked for during a discard opens (ba46c63)
- Files: All opens in two commands whatever is open, and a Git failure is said (827b765)
- An open submodule folder no longer clears what Git ignores in Files (c1b4a9e)
- Name the agent in the editor's dev tooltip, and describe the usage card as it is (f8e784f)

### Updating

- Update waits for the text you have not saved, and says where it is (088587f)
- Update lists the texts it would drop, and asks before it discards them (02b2f52)
- The question of Update opens under its button in Settings (5dba313)
- Keep projects open while Director looks for an update (e7c6937)
- Keep the release notes when two windows look for them at once (4b74aa8)
- An update stopped by a full disk leaves no half copy behind (93056b8)
- Update past an old damaged events file, and name the file that defers it (5637a68)
- Wake the lead again after a damaged event file, and update past a message nobody can receive (06e2cff)

### Speed

- The Board draws the cards on screen, whatever the number of tickets (01f3031)
- The Board sorts its tickets once, not at every draw (d24b642)
- Keep the lead's wake-ups going past a damaged file, and scan at rest for a third of the CPU (befc85e)
- Director asks Herdr for its lists six times less often (5c1fba8)
- The ring of a working dev turns in small steps and costs little (0efc463)
- Read less for the status header, and keep it through unreadable lines (81f8368)
- Add a launcher that keeps the compiled code of repeated commands (59ef0ae)
- Start the status and watch commands from their kept compiled code (658b4ee)
- The window's own director-dev calls start in less time (f07ea01)
- director-dev starts about 20 ms sooner (26ef952)
- A team member without a chosen agent is saved without loading director-dev (ffaa114)

### Reliability

- A restart, a layout or a reading cut short goes on by itself (e860ecd)
- A lead whose turn is over is woken while its own commands still run (7d5f892)
- A lead that never left for its restart starts afresh when it is quit later (10fc048)
- A dev keeps the report it wrote before a question, and gets one command at a time (9f1ed57)
- An answer keeps the report also when Herdr counted the question as a turn (71b309f)
- Closing the lead's tab during a send gives the previous report back (37a1d5f)
- Notes keep what you typed, and Away cannot start on unreadable settings (60a976d)
- Stop waiting for Herdr after ten seconds when opening Director (65f25d4)
- Open Director from a removed folder, and say why a restart cannot be saved (a880959)
- Remove the second helper row left when Herdr answers too late (14b1402)
- Never read Codex and Claude flags from the words of a prompt on macOS (123053b)
- Offer Auto issue again when its settings file is damaged (4054980)
- Name the damaged file when GitHub skips cannot be read (9c66b99)

### Privacy of issue reports

- Scrub more private names from issue reports and ask the right project's consent (67bb646)
- Keep a connection's host, database and user out of reports, and recover damaged consent (ddcb8dd)
- Keep teammate and private agent names out of reports, and an agent's state between checks (c0d76a1)

### README and guides

- Show the new pages in the README (70118df)
- README pictures with the bar on every page, and an open menu keeps the keyboard (ded31a5)
- README names the buttons and pages as they are on screen (189da4a)
- README: a decision of the Away summary opens in Decisions (0105aa1)
- Explain added agents, several agents per teammate and who takes the tickets (031aaa1)
- Describe the refusals, lookups and private names as they are (d411389)
- Describe scans at rest, damaged sources and the kept compiled code (cf9b6e6)

### Tests and tooling

- Describe teams of named teammates in the contract (744eb26)
- Contract: ACP agents that follow the registry, several agents per teammate, who takes the tickets (3845f02)
- List director-acp in the release inventory (b56f4cf)
- Cover killed downloads and simultaneous adds in director-agents (c99e061)
- List director-acp and director-agents with the other commands, crash reports included (83cc40d)
- Show ACP agents in every state in the UI sandbox (dabb6a3)
- Add an agent for real and open slim Settings in the UI sandbox (3c36980)
- Let every view that loads main.js alone work without added agents (6182c93)
- Align the ACP contract with what was built and report director-team assign faults (9159559)
- Check the sandbox team by its lists of agents (f01f2e9)
- Add tools and tests that attack ACP agents from the outside (3af6f42)
- Compare a dev's whole day on a native stand-in and on an ACP agent (f638307)
- Judge the agents by the contract, not by one way to fulfil it (4e40384)
- Attack ACP devs through director-dev too, and keep the everyday run short (3738212)
- Run the ACP battle in a third of the time with the same attacks (a882d26)
- Put the note about hold beside the button it explains (c108196)
- Give a silent npx version its 120 seconds in the battle tests (f5a3314)
- Check the two agent tools before installing, like the others (5fce964)
- Bring the contract and the screen guide in line with added agents and the working ring (3e3fb32)
- Describe the Team and Add agent pages in the screen guide (2ddf906)
- Contract: workflows, connections, reusable teammates, and tickets that can match Linear (de56ea2)
- Give the editor's Close test a timer (346ae5d)
- Contract: workflows run in n8n, and agents can talk to each other (30f046d)
- Prove connections on real protocols, and show them in the sandbox (ec8e33e)
- Move the ticket helpers to ticket-model.js (6770af4)
- Move Decisions to decisions.js (2541193)
- Move the open ticket to ticket-page.js (3467d71)
- Start common.js for what the cockpit's files share (c0f3bd2)
- Move the I'm away and Exit dialogs to dialogs.js (54a51ca)
- Move Settings to settings.js (8162af4)
- Move Overview to overview.js (0063743)
- Move the bar and its menus to shell.js (874c272)
- Split the panes tests by screen (0616ad6)
- Say which file draws each screen (8b75b37)
- Contract: how Director sets up n8n, runs a workflow and reads a run (fca6b60)
- Test workflows through the real director-connect (da36ff5)
- Let page tests ask whether a run is live (b06f9bd)
- Let a list show its selected row, and a menu follow a field being typed in (bc01827)
- Let a line of a list hold a switch (e5c879d)
- Let one page router serve the part that draws the page (e63c0f1)
- Open the Tickets tab of the side panel from the sandbox again (017e3a4)
- Drop the imports that the new headers no longer need (6c2030a)
- Describe the new Overview and side panel (15704cc)
- Test the keys of the app from every page (d22f141)
- Test that an old tab gets the height of the new bar once (ea1e07b)
- Let the sandbox's view command reach the side panel and the Board again (cec773a)
- Tests refuse the elements that a real window refuses (5eee6f3)
- The sandbox can open a first start, with nothing in it (e68f46e)
- Tests: the hard link check of director-dev also runs on Python 3.9 (3743ec9)
- Show no path of this machine in the sandbox's connections (4a5e2be)
- Drop the old gear button and its picture (a0254e7)
- Check for empty children in one place (d584ec2)
- Test the panes with the new Settings, in a file no run can miss (436246a)
- Give the sandbox tickets priorities, labels and links, and up to 300 of them (214c083)
- Add the chevron that points up (ca2a904)
- Test that every file of the mod imports the names it uses (d27838f)
- Test that a narrow Board has one header and an empty one speaks once (7e08724)
- Load the ticket files in any order (fbe5301)
- Tests: the last two files that did not pass on Python 3.9 (6fc6a39)
- Tests: the start of the next ticket is offered, and a moved menu item is scrolled to (7618937)
- Remove a usage helper nothing calls (8312cf6)
- Tickets: drop a helper used once (066f4cb)
- Leave old metadata names to the migration code (c1aaba9)
- Two status commands lose the parameters nobody passes (682305a)
- The migration test expects an update past a message nobody can receive (a2c82d6)
- The upgrade, update and sandbox tests build their repositories and start the sandbox once (8e41124)
- The ticket tests keep the compiled command between their 1,500 starts (b5d359f)
- The tests copy their repositories without Git moving files underneath (ef7cb4e)
- Remove the drawing helpers that nothing calls since the pages moved under the bar (9b46209)
- Test that Reset the layout answers while the lead starts (f5f0488)
- Tests: reach the dev lookup again, and know a finished run by its id (5b4ecae)
- The sign-in test waits for the last report, however slow the machine (7e9c40a)
- The tests before a release run in four parts at once on GitHub (aefab00)
- Two tests no longer fail on Linux, where files written together have one date (6fd6b86)
- A test no longer waits forever with a Mac's own Python, and no test server is left running (a716107)
- Give the lead's launch tests the list of pages (bfd84b0)

## [0.1.76] - 2026-12-24

- Let the Update button work while a Director tab is open (6ecebcd)
- All shows a new file in an open dev folder at once again (5802c17)
- Save writes the file at once, so closing the window cannot lose it (ab1e36a)
- A closed view no longer blocks the others, nor leaves Checking or Updating on screen (d65e4d1)
- Closing the editor right after Save still writes the file (5361b91)
- Closing the Board during its first ticket read no longer leaves the others loading (00ad87a)
- Keep New ticket on the first line of the Board at 1280 px (f94bfbc)
- Write the time of the last good ticket read like the other dates (b8bc2cc)
- Headers and dev cards leave out a tag that does not fit instead of cutting it (c02b18c)
- The narrow Tech lead header leaves the project and branch out instead of showing "ac…n" (cf7405a)
- Opening Director no longer writes an error in Herdr's log at each redraw (c2fdfb5)
- Clear Herdr's error banner soon after an interrupted draw (c76089a)
- Size the bar again when Herdr reopens at another zoom or window size (f18a005)
- Closing a view early no longer leaves the others loading (6acd39c)
- Accept the usage lookups of a spread launch in any order in its test (f701005)
- Name the context limit only when director-status knows it (6b64ade)
- Restart a lead whose account cannot be read (752ae54)
- Say that commands were added only when one was (20a1d9e)
- Keep your own copy of a command after leaving Director's out (7e19f67)
- Remove the New tab entry too when an install is stopped (a4e59ba)
- Never leave skill links nobody owns in a new Claude account (fd340ac)
- Let a stopped uninstall be finished by running it again (d128e60)
- Accept issue reports that say GitHub from a name+github address (f6304e2)
- Finish an update when only the end of the pull was cut (8c27d02)
- Say that an update was cut instead of blaming the files it wrote (51fb1a2)
- Say what syncing the ticket files does and does not guarantee (6973862)
- A small clock correction no longer sends the lead the same wake-up twice (54eb1e5)
- Check who owns a ticket even when another ticket has no status (f7fe1a5)
- A new lead engine saved without the agent list no longer changes which agents devs may use (527af2e)
- A Settings value set back after a partly failed save is really saved (ec3c3a0)
- Remove the unused fresh option of readBoard (e3d4461)
- Stop polling the ticket command in a project without tickets (1460498)
- Keep the keyboard where it was when a List row or heading is clicked (dadd68a)
- Open what was asked on the Board once tickets can be read again (d44b8a2)
- Stop starting a process every two seconds for unchanged Dev Team cards (a567965)
- Keep the header filled in while the machine is too busy to answer (f61e914)
- Keep the lead's playbook out of every command line (64a84f8)
- Free the Inspector's ticket view when it goes away (0f60913)
- Run the lead launch tests on several cores by splitting their file (30912ce)
- Keep the restart requests of two leads apart (4738003)
- Name the Settings panels as the window does (c7d89e9)
- Send an answer that starts with a dash (bef568c)
- Follow an answered dev correctly and faster (c0d5b79)
- Pick an engine without waiting for each usage lookup in turn (c6a1fec)
- Say that a handoff is too long, not that it is badly encoded (c6807f4)
- Keep the previous report visible when ask is interrupted (3fad0cc)
- Point out a mistyped dev name in stop and note (0689694)
- Do not lose track of a dev that Herdr was slow to start (0f51f14)
- Say why a dev exited at startup (c9a645f)
- Launch a dev even when another one closes at that moment (d9b10b5)
- Refuse a bad brief before launching the dev (22d3d23)
- Check who owns a ticket without starting director-ticket (a844b49)
- Keep waiting for a dev when Herdr is slow to answer (e01d85e)
- Never lose a disk change or an attribute without saying so in the editor (1243650)
- Say when Git lists too many files for Files to show (b8d50ba)
- Show whole rows of worktree chips in Files (7fc9480)
- Show a single rounded corner around the file editor (26ada8e)
- Show the files of a new repository that uses SHA-256 (5b15aa2)
- Stop offering to open submodules and nested repositories as files (8bcdac8)
- Move to the next match on every fast F3 press (b18ed37)
- Say in plain words that another layout change is running (2a33af2)
- Keep line endings and extended attributes when the editor saves (42feb71)
- Tell a deleted file from a changed one, and save only real edits (d9cbb36)
- Stop the open editor from starting Python on unrelated file changes (3cbda93)
- Pause between Files scans while a dev is writing (e8112fc)
- Name the model group of Antigravity limits that share a window (c3c33a0)
- Count new binary files as binary in Files on macOS (99c621a)
- Stop announcing "out around" now just after a usage reset (51c2fec)
- Insert real tabs with the Tab key in Makefiles and Go files (68bd18a)
- Keep the saved text in the editor when a disk read overlaps Save (d5ac02c)
- Finish a layout cut by a reload or by sleep (c57d868)
- Never announce an update that installed nothing (24ff4c0)
- Say when the status is slow instead of blaming the installation (fa9e386)
- Keep the lead's conversation when its session cannot be read in time (dd547c4)
- Restart every lead that asked, not only the last one (e5d6af9)
- Read account usage every 16 s, and redraw only when something changed (414c37d)
- Release the dev notes text field when its dialog closes (d8953ba)
- Explain a missing project folder in the lead pane (6568088)
- Never leave Checking or Loading on screen after a reload (6fc675c)
- Type each user request once, into one lead (78aba0a)
- Open one Director tab on a double launch, and survive closing a duplicate (d6400a3)
- Keep a new choice in the bar when an older settings read ends late (76b6989)
- Keep Start lead and queued restarts when settings are saved meanwhile (468abaa)
- Recover the Director tab after a failed project check (9ab7746)
- Let migration tests finish on a busy machine (d74b88f)
- Offer the newer release in the UI sandbox again (42d855f)
- Point to stop after a failed sandbox start (9173557)
- Say when a reinstall leaves link mode or adds the commands back (b6a9ca2)
- Say that an install is waiting for another one (547b3c5)
- Bring back a Git hook an interrupted install had moved aside (b24c17a)
- Install from any folder without running its Python files (a58e0f1)
- Finish an interrupted install instead of freezing its commands (b192ee8)
- Delete the statusline snapshots of terminals closed long ago (602175e)
- Start the statusline and the header refresh with less work (1c27d98)
- Show the real context size right after a Claude session is compacted (a35e97a)
- Follow long Codex turns and large transcripts without reading them again (1a28f86)
- Let a repeated reply command close the issue when only the close had failed (1e5888b)
- Stop pausing Auto issue for an unrelated file or a damaged queue (268f456)
- Keep the user, organization and repository names out of public issue reports (d367152)
- Explain what blocks an update instead of showing a raw git failure (bf849d5)
- Notice a release within the hour after an offline update check (ff6c9a5)
- Offer an update again in link mode when its install step failed (78e7e71)
- Say when the clone's branch does not contain the offered release (2db0748)
- Check for updates with the SSH key or program configured for the clone (c6f2130)
- Report the limit a Claude context percentage is measured against (ddf6d2e)
- Keep the headers of a project with many devs from missing their refresh on a loaded machine (45dd797)
- Refresh Claude and Codex headers on macOS without asking ps again for each session (7f8488b)
- Each live dev no longer starts a process every second (7641871)
- A power cut can no longer leave an empty ticket file or queue (0671ee5)
- Ticket commands start about 20 ms sooner (07d0674)
- List and show stay usable when a ticket was edited by hand (6a6f3f6)
- A request survives a command killed while a newer one is being saved (42105a1)
- Closing the Dev team pane leaves no temporary folder behind (3e227a2)
- An unreadable dev number no longer stops the activity rows (3ac5371)
- Wake-ups and CI checks continue after the clock moves back (7c9cafa)
- The lead is told once that a ticket is ready, not after every edit (1248e8b)
- A failed New ticket can be retried without creating duplicates (6dd90a7)
- Stop starting a process every two seconds for an unchanged Board (74e9875)
- Point Board messages to Settings → Tech lead (bd8cddd)
- Open and edit tickets from the keyboard (8cbd25a)
- Name ticket fields plainly and say when filters hide a new ticket (4615025)
- Ask before Esc discards typed text (355791e)
- Explain in the editor that a CI target can only be replaced (6ff70c3)
- Keep tickets on screen when a read fails, and let messages be dismissed (2c82c59)
- Show the right block reason again after a failed read (18702d7)
- Tell the user when the Brief withholds a message (66dfaa8)
- Keep the Brief short on projects with many closed tickets (b57b8c1)
- Move to todo no longer pulls back a ticket the lead already started (62758b9)
- Narrow dev cards and the narrow lead header drop what does not fit instead of cutting it (9bbaf2d)
- The hint for agents without a known flag no longer contradicts Auto-approve (e9ad0bc)
- Changelog says when the release notes could not be loaded, and dates read like the rest (a7e8d00)
- Decision dialogs grey the Board in the light theme instead of turning it black (cc23798)
- Exit says first that worktrees, tickets and settings stay (9033910)
- Decisions shows "!" instead of "0" when the tickets cannot be read (4d81a36)
- Settings shows its two columns when Herdr is zoomed out (33c8deb)
- Clicking a card, a choice or a gear leaves the keyboard where the user was typing (17554aa)
- The Settings footer no longer doubles the period in a reload error (4732931)
- A control that leaves and returns between two draws keeps its keyboard access (0260875)
- Messages, cards and docs use the names shown in Settings (9efdefa)
- Every control in the bar, the headers, Settings and the dialogs works from the keyboard (afacc26)
- The context tooltip names the limit behind Claude Code's percentage (a98473e)
- The Board says why a requested ticket did not open, and disables its button during a decision (b366c8b)
- Save in Settings shows its progress and says what was kept when something fails (58001f8)
- Settings stays usable when the agent list or a reload of the saved settings fails (af2d9ef)
- Settings keeps the lead's model, effort and account after trying the other engine (c3ddcfd)

## [0.1.75] - 2026-12-23

- Settings hides duplicate Claude models and labels saved or pinned versions as fixed (cbc85f9)
- Add links to GitHub, the issue form and the MIT license at the bottom of the Changelog (58aea18)

## [0.1.74] - 2026-12-23

- Say that the Director layout option only adds the Director icon (66d6d77)

## [0.1.73] - 2026-12-23

- Retry the project check while an install holds the lock (d693fd3)

## [0.1.72] - 2026-12-23

- Tell the lead not to wait on dev rows (ca5c868)
- Fix watcher tests on Python 3.12 (383c723)
- Keep one sidebar row per live dev, working or idle (95e0c55)
- Add Branches and Open PR/MR delivery options (8644b45)
- Order levels Local, Ask, Auto push: Ask now merges locally and asks before pushing (fc186c7)
- Spread load across providers by default (098c742)
- Show activity watcher work as lead helper rows (cd0fbf8)

## [0.1.71] - 2026-12-23

- Keep a successful turn when its log cannot be saved (c227810)
- Give each integration level its own icon (d566f86)
- Add Spread load across providers for new devs (5bce579)
- Forget plan limits when a config folder signs in to another account (5e79afe)
- Keep every Claude plan window of an account shown (a50be0d)

## [0.1.70] - 2026-12-23

- Keep integration and lead decisions project-specific (acf65d6)
- Separate integration levels from lead decision presets (999e6bf)

## [0.1.69] - 2026-12-23

- Install the issues skill across migrations and make copy updates retryable (014e28c)
- Check the GitHub command and both Claude skills in the distribution (f05e0d2)
- Let a pasted issue link and a named issue be handled (2138538)
- Teach Director leads to triage GitHub issues and announce verified fixes (015d2b0)
- Respect skip timing and prior resolutions in GitHub issue triage (4bd3e7a)
- Add director-github for issue triage and duplicate-checked replies (ce81df6)

## [0.1.68] - 2026-12-23

- Show a working lead only once in Herdr’s Agents list (279fc82)
- Show Tech lead and Dev team icons on ticket assignments (0c3d223)

## [0.1.67] - 2026-12-23

- Keep migrated projects working after macOS renumbers the volume (a40fd3d)

## [0.1.66] - 2026-12-22

- docs: move the video link into the header links (c2ee73a)

## [0.1.65] - 2026-12-22

- docs: shrink the README video to one line (d9f5cfb)

## [0.1.64] - 2026-12-22

- Require Git 2.31 or later before installing, upgrading or migrating (7bdc1b2)
- ci: pin setup-uv to an existing tag (81a0a07)
- ci: require Python and Node tests before releasing the tested commit (f28b9b9)

## [0.1.63] - 2026-12-22

- docs: add the product video to the README (6c7ca46)

## [0.1.62] - 2026-12-22

- Give Tech lead, Dev team and Inspector distinct header icons (cbdfdbe)

## [0.1.61] - 2026-12-22

- Keep the last dropdown option visible in short windows (91d24e6)
- Add a mouse and keyboard accent picker to Settings (55f7831)

## [0.1.60] - 2026-12-22

- Refresh verified Dev team feeds after monitor updates (5327e97)

## [0.1.59] - 2026-12-22

- Report project activity to Herdr from the Dev team pane (7d4c035)

## [0.1.58] - 2026-12-22

- Warn when a lead or dev launcher drops Director arguments (70e7663)
- Show elapsed time beside progress on live dev cards (aca99f9)

## [0.1.57] - 2026-12-22

- Move the upgrade guide for earlier installs to docs/UPGRADING.md (854248f)

## [0.1.56] - 2026-12-22

- Customize the Director accent and label projects in Settings (7a3018a)
- Select effort by model and combine model and effort in session headers (348d9b1)

## [0.1.55] - 2026-12-22

- Refresh account model menus and effort choices from local engine catalogs (ed41505)
- Require per-project consent for Auto issue (5a0895f)

## [0.1.54] - 2026-12-21

- feat(layout): copy the active personal layout and preserve custom renderers (bbf3b9c)
- feat(layout): add opt-in Director marks to Herdr tabs and pane headers (b24870f)
- fix(director): match private report names on word boundaries and explain refusals (58fc925)
- feat(director): add opt-in public issue reporting for Director faults (36774ab)

## [0.1.53] - 2026-12-21

- fix(migration): serialize project first use and preserve existing Director branches (db3d587)
- Use the lead account for devs on the same engine (b83545b)
- fix(director): reject delegated lead questions even without --wait (d9f1b5e)
- feat(director): prevent lead waits for delegated decisions (9750f85)
- Keep decision forms and actions reachable in small panes (f9a7884)

## [0.1.52] - 2026-12-21

- feat(director): guide upgrades and finish the sandbox and release cutover (8590215)
- feat(migration): integrate Director cutover and first-open project recovery (55efeb2)
- feat(director): switch Herdr views, storage and lead messages to Director (78a6420)
- feat(director): switch Python tools and lead sessions to the Director runtime (14bea04)
- docs(migration): agree on Director runtime names across CLI and UI (968919f)
- refactor(director): move the mod, commands and skill to their Director paths (2280a86)
- feat(migration): prepare verified upgrades before changing linked checkouts (ace3821)
- feat(migration): plan reversible project, worktree and report migrations (b3b3e1c)
- feat(migration): journal home changes and rebind verified Herdr panes (ca2e330)
- test(migration): freeze the pre-cutover baseline and define transaction interfaces (3799b7a)

## [0.1.51] - 2026-12-21

- fix(director): fill the Inspector pane and identify devs by engine (30bd34f)

## [0.1.50] - 2026-12-21

- fix(update): swap verified copies and defer busy linked pulls (807dd0c)

## [0.1.49] - 2026-12-21

- Align Director pane headers and terminal titles, compact controls and keep the version visible (03bbf73)

## [0.1.48] - 2026-12-21

- Add a 1280x640 Director social preview image for GitHub (f45aed8)

## [0.1.47] - 2026-12-21

- Point the README clone URL at the renamed herdr-director repository (f1225d1)

## [0.1.46] - 2026-12-21

- feat: add Director command, environment and skill aliases alongside Claudex (be5d71a)

## [0.1.45] - 2026-12-21

- Add a project-specific Brief beside the native Tech lead terminal (84e2210)

## [0.1.44] - 2026-12-21

- Introduce Director and explain how to delegate product decisions in Herdr (37a4f84)

## [0.1.43] - 2026-12-21

- Reuse Director navigation icons on the Board and check linked decision counts (0bf213d)
- Tighten Director section labels and separate decision metadata (87f4828)
- Redesign the Director Board, ticket drawer and decision flow (7bf1e3d)

## [0.1.42] - 2026-12-21

- Redesign Director navigation, controls and project settings (5cd027d)

## [0.1.41] - 2026-12-21

- T-94 Redesign the Director tech lead and dev team panes (5f9812d)

## [0.1.40] - 2026-12-21

- T-96 Redesign the Inspector and file editor with Director controls (4776a70)

## [0.1.39] - 2026-12-21

- Build the Director design system and migrate Herdr surfaces (9bcf4a2)

## [0.1.38] - 2026-12-21

- Files: dim Git-ignored entries in All for each worktree (d75c388)

## [0.1.37] - 2026-12-21

- Read the live checkout version for linked Claudex installs (9756639)

## [0.1.36] - 2026-12-21

- Make playbook re-read reminders silent for the user (8b2a06c)

## [0.1.35] - 2026-12-21

- Add confirmed project exit to the Claudex bar and resume on Start lead (8ef5a3b)

## [0.1.34] - 2026-12-21

- Read the shared lead handoff at startup and clarify same-version playbook changes (1880798)
- Give leads their role at launch and flag missing playbook acknowledgements (a1e3788)

## [0.1.33] - 2026-12-21

- Share lead handoffs, project memory and instructions across engines (7973bba)

## [0.1.32] - 2026-12-21

- Wrap long decision text and let answer buttons grow to fit (fcc754d)

## [0.1.31] - 2026-12-21

- Scope ticket progress to each handoff, exclude pauses and retain investigation reports (f712761)

## [0.1.30] - 2026-12-21

- Files: create and open a new file in the selected worktree (ef91d82)
- Supersede queued ticket requests when the user reassigns or withdraws them (c771265)
- Describe queued and dev starting in the README and contract (22c4491)
- Distinguish queued requests, dev startup and history on cards and explain CI review (0aeb4e7)

## [0.1.29] - 2026-12-21

- Add the per-project Decisions menu beside Integration (51ea13d)
- Restore repo change approvals below Full auto and document Decisions (e6f16f9)
- Read per-project Decisions and apply them to lead choices and actions (cceebe0)

## [0.1.28] - 2026-12-20

- Clear "Updating…" as soon as a reloaded mod finds an apply it did not start (d9da0f0)

## [0.1.27] - 2026-12-20

- Allow revision-only edits and Resume on paused tickets (99425a4)
- Guard editor saves with the ticket revision and refresh on conflicts (0d57d3c)
- Verify ticket dev identity, show live activity and reconcile concurrent edits (166f6f5)
- Tell the lead to show its activity on dev tickets (c150bed)

## [0.1.26] - 2026-12-20

- Detect outdated lead playbooks and request a full re-read (8e94c82)
- Guard automatic ticket transitions and track lead activity (916cc5d)

## [0.1.25] - 2026-12-20

- Choose the project integration level from the bar and move Swap to the ⋯ menu (1821fe7)

## [0.1.24] - 2026-12-20

- Clear a stuck "Updating…" when a mod reload ends the apply task (12c5522)

## [0.1.23] - 2026-12-20

- Add Full auto integration with reviewable lead decisions and flagged changes (4001129)

## [0.1.22] - 2026-12-20

- Keep UI sandbox sockets below the macOS path limit (22df35a)
- RECIPE: new tickets default to backlog, play button moves them to todo (07eddf5)
- Default new tickets to backlog in the UI and add a one-click move to todo (db6cff6)

## [0.1.21] - 2026-12-20

- Default uncapped away concurrency to the selected Dev ticket count (4ce59f9)
- Add bounded away mandates, dispatch checks and linked return summaries (384943f)

## [0.1.20] - 2026-12-20

- Follow GitHub checks on reviewed tickets and wake the lead on new failures (17ce47b)
- Queue private dev notes from cards and remind verified idle sessions (39b106d)

## [0.1.19] - 2026-12-20

- Wake verified idle leads with private project event batches (8af6530)
- Add investigation tickets with Markdown review and confirmed implementation (c5e9613)
- Add To decide to the Board with revision-checked answers and linked ticket waits (04cde53)

## [0.1.18] - 2026-12-20

- Add engine-reviewed dev permissions for Claude Code and Codex (32bb7eb)
- Cap concurrent devs per project and show ready tickets waiting for a slot (3669787)

## [0.1.17] - 2026-12-19

- Retake the Settings shot with the Integration choices (658af46)

## [0.1.16] - 2026-12-19

- Resume the last verified lead session after a core restart (c3bee5f)
- Recover the lead and feed in their own panes after a reboot (6faa208)

## [0.1.15] - 2026-12-19

- Note extra Codex prompts through symlinked folders in Ask first mode (9e31186)
- Lead the Claudex README with five benefits of parallel coding (d1a4562)
- Require a README update or a Docs trailer for user-facing changes (0e48a2e)
- Keep looking for parallel work across lead tasks and project tools (f72a813)
- Make parallel work the default for Claudex leads (b878688)
- Run the Python tests in parallel and both suites at once (0529e43)

## [0.1.14] - 2026-12-19

- Read the integration level per project only, as Settings shows it (ef23a60)
- Gate lead integration on the current project setting and full checks (eca3530)
- Add per-project integration choices to Lead settings (6acf80d)
- Report flow metrics for all completed tickets in claudex-ticket stats (5e56fdd)
- Retake the README picture on v0.1.13 (e3863ce)

## [0.1.13] - 2026-12-19

- Use Auto as the initial Board layout (0a202a8)
- Show Dev Team plan usage only in badge tooltips (614d878)

## [0.1.12] - 2026-12-19

- Tell Update when the clone has local commits origin lacks (20da11b)
- Start the lead in the login shell a core restart leaves in a lost terminal (3326246)
- Retake the Settings shot with Antigravity's detail now that the harness forwards cx (ee4ad78)
- Forward render cx in ui-sandbox harness and settle agy model load failures (a3a2ebd)

## [0.1.11] - 2026-12-19

- Open Claudex in the current tab's folder, like a new Claude or zsh tab (#1) (57ab57e)

## [0.1.10] - 2026-12-19

- Retake the README picture with the real claudex-dev syntax and calmer usage (2f64f9e)
- Use real claudex-dev syntax and calmer usage in the sandbox demo (726a05b)
- Refresh the README picture and add Board, List and Settings shots from the demo sandbox (dd7916b)
- Make the UI sandbox an anonymized demo: fake agy, own HOME, numbered devs (5061f2b)

## [0.1.9] - 2026-12-19

- Name the window in the Antigravity badge verdict after the pace merge (bb8de9f)
- Hide Gemini CLI: Antigravity supersedes it (T-39) (b6a4fbf)
- Run agy devs through known launchers and find agy without mise on PATH (7ff0835)
- docs: document Antigravity (agy) as a full dev engine (3633643)
- Show Antigravity as a full dev engine in Settings, headers and dev cards (796208a)
- Add Antigravity (agy) as a full dev engine in claudex-dev and claudex-status (5081ad2)
- Make the Board's Auto width really fit the window and caption the switch (945cb4d)
- Project early-window bursts conservatively and list the pace verdicts in the README (da46c65)
- Judge plan usage by pace, not only by the share used (a12500b)
- Show agent stats on Dev Team badges, a Plan usage card, and rename Files to Side panel (3f51815)

## [0.1.8] - 2026-12-19

- docs: mention the Board width switch in the README (d8b8582)
- Add a Default / Auto width switch to the Claudex Board (0499331)
- Retry a timed-out hc send to an idle dev without sending twice (8d9b2dd)
- docs: describe the multi-agent Dev Team header (1bc91bd)
- Show every allowed dev agent in the Dev Team header (cc109bc)
- docs: mention Check for updates and the Board List view in the README (7db4a3c)
- Add Check for updates beside the version in the bar and Changelog (c618623)
- Rename restored Board tabs while preserving custom titles (2c9897d)
- Give Claudex Board fixed-width columns and a per-project List view (47d7c52)
- docs: describe the reordered bar in the README and RECIPE (7024f2e)
- Reorder the Claudex bar and show the installed version and Update beside the logo (62f6cf9)
- docs: rewrite the README for newcomers and align RECIPE and the skill description (dd0077b)
- Show account model and effort defaults and number live and review dev cards (8f9bc3b)
- Assign project-local dev numbers and retain them on tickets (3da5ea1)
- Resolve Claude and Codex account defaults for new sessions and terminal headers (ea80ef8)
- Open the project Kanban in a reusable Board tab from the Claudex bar (11251ea)
- Show dev numbers in Tickets and Files worktree tooltips (b2bdf6f)
- Separate the Tickets list from the full-tab Board and keep cards visible while editing (6671a4c)
- Compact the Claudex bar, headers, dev cards and Settings (8f20606)
- Compact the Tickets list, adapt the board to panel width and move actions into the editor (a92815b)
- Hide internal changes and commit metadata in release notes (17d62cc)
- Compact the Files panel and keep the selected worktree across Git lookup failures (e2b940e)
- Add a UI sandbox: an isolated Herdr window with Claudex and a fake project (de1b00b)
- Keep tests from inheriting the calling terminal's Herdr identity (8fc32b2)
- Only update the project label on the Claudex lead terminal (756c683)
- Track ticket dependencies and show waiting work in List and Board (1bddb7b)
- Show per-agent dev settings beside a compact agent list (0ffca26)
- Resolve dev settings per engine, add Gemini auto-approval and skip zero-minute ticket samples (c81f5ac)
- Use the engine tint from Files for ticket dots and cards (7702d2c)
- Notify the lead of cancellations, blocks and comments and show progress in Devs (b4115fd)
- Show ticket estimates, time spent, progress and comments in List and Board (5f37cf5)
- Track ticket estimates, time, progress, comments and blocked or canceled work (43750bd)
- Choose allowed Herdr dev engines in Settings and distinguish backlog notifications (393a755)
- Keep Claude and Codex commands independent of the Herdr catalog (f88566f)
- Support project-approved Herdr agents as dev engines (05cd2c4)
- Add a filterable Kanban board to Tickets and remember the view per project (c1a9aa9)
- Park backlog tickets until the user moves them to todo (46b411c)

## [0.1.7] - 2026-12-19

- Send lead commands and ticket notes as no terminal (de1e558)

## [0.1.6] - 2026-12-19

- ci: use actions/checkout@v5 in the release workflow (a96cfbe)

## [0.1.5] - 2026-12-19

- Show available Claudex updates in the bar and add a Changelog tab to Settings (0fd1978)
- ci: release main pushes with GitHub Actions (572b429)

## [0.1.4] - 2026-12-19

- Keep usage limits visible in narrow lead and dev banners (ff45070)

## [0.1.3] - 2026-12-19

- feat: check and apply Claudex updates and list release notes (2e076a3)

## [0.1.2] - 2026-12-19

- Follow the verified lead's Git project and require consent outside Git (dcebfbc)
- Cancel stale lead restarts and start directly from a verified shell (4975143)

## [0.1.1] - 2026-12-19

- feat: bump the version and generate release notes on main pushes (0bd6a42)

## [0.1.0] - 2026-12-19

- test: make lead_launch tests pass on macOS (4612ba4)
- fix: build the Claudex tab opened from the New tab "+" menu (a7c4f42)
- fix: recognise Claudex panes after a herdr-core restart (f87b523)
- docs: mention the in-review card in the first session (4eecadb)
- Adopt empty Herdr JSON files left by older uninstallers while preserving symlinks (48aaed9)
- Keep finished devs visible in review and open their branch in Files (1c8024b)
- Reapply Claudex pane sizes after large window resizes (21172a7)
- Resolve Claude header effort from the session and per-model settings (2c0b4cd)
- docs: explain Claude Code’s folder trust prompt on first lead launch (fde848e)
- Target the installed Herdr window, clarify engine setup and clean up empty installer-created JSON files (060b7ee)
- Show why Claudex setup is waiting for a hidden window (de41193)
- Initial commit (bbca822)
