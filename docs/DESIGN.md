# Director design system

Read this page before you draw anything in Director. Paths start at the root of the repository.

**You direct. Your AI team delivers.** Keep the lead terminal available from the first prompt.
Use the open D at 16 px or larger with a quarter of its width clear on each side.
Use `directorMark(t)` for the in-app mark. It draws the mono mask, in coral by default and in the current action color for
custom accents. Draw the D at 16 px beside other icons: `Director-mono-16.svg` has its edges on whole pixels, and so has
`Director-mono-14.svg` in the 14 px tile of a tab. Never draw it with `image()`: Herdr shrinks a picture without smoothing,
and a small D gets steps on a screen at scale 1. Keep the graphite icon in New tab: Herdr draws
it with `image()` at 14 and 16 px, so the file has the 14 px drawing and says 28 px.
Use the wordmark on dark backgrounds at 136 px or wider. The banner, icon, wordmark and presentation-only motion SVG live in
`assets/brand/`. Reserve the line pattern for the banner and decision card. Keep reading surfaces plain.

## Rules

1. The accent (`action`, `primary`) means the user's direction: a decision that waits for them, the single primary button
   of a view and the focus ring. **Selection is neutral.** A link is `text`, underlined on hover.
2. A color is a state. Neutral text is `text`, `secondary` or `muted`. In a list, never color an account, a model, a
   branch or an engine.
3. No outline on something that is not a control. No outlined pill in a row.
4. One change of surface or one line between two zones, never both.
5. Color never carries a meaning alone: a shape, an icon or a word says it too.
6. Weight 400 is for reading, 500 for titles, names and buttons, 600 for page and section titles only.
7. No emoji and no text glyph as an icon. Use `statusIcon`, `priorityIcon` or `uiIcon`.

## Choosing colors

`mods/director/director.js` exports the two palettes, `palette(appearance, reducedMotion, accent)`,
`agentIdentity`, `type`, `lineHeight`, `size`, `buttonSize`, `spacing`, `radius` and `motionMs`. In a view, call
`directorTheme(cx, reducedMotion)` from `theme.js` on every render and pass the result down as
`t`. Most surfaces already receive it. Use the named roles below. The background of Herdr's own `theme()` decides, light or dark.
`cx.theme().appearance` follows the system instead, so it is only the fallback. Never read either one yourself.
Herdr draws native terminal contents and system controls. Director owns its panels and syntax colors.
GPUI fixes syntax at editor creation, so a change of appearance rebuilds the code control from
the current buffer and selection. Its native undo history and scroll position may reset.

The table describes the default orange. A custom swatch changes `action`, `primary`, `ink`, `mark` and `primaryHover`,
nothing else. `accent.js` adjusts its brightness to keep the action readable on every surface and distinct from the
status colors. Herdr persists the swatch and repaints all views when it changes.

| Surface or line | Dark | Light | Use |
| --- | --- | --- | --- |
| backdrop | #0D0E10 | #F3F3F1 | The bar, column, page behind a dialog |
| panel | #131416 | #FFFFFF | Page, headers, pane headers |
| tile | #1A1B1E | #FAFAF9 | Quiet fill: input, code, group header |
| raised | #1C1D20 | #FFFFFF | Card, menu, dialog, toast |
| hover | #1E2023 | #EFEFED | Hovered row or ghost button |
| selected | #27292D | #E5E5E2 | Active item, checked row, open trigger |
| divider | #202226 | #E8E8E5 | Line inside a surface, card border |
| stroke | #2C2E33 | #D9D9D5 | Border of a menu, a dialog or a secondary button |
| control | #6E727A | #7F8186 | Border of an input, empty checkbox, off switch, empty status ring |

`divider` and `stroke` are decoration. Never let them alone mark a control: that is what `control` is for (3:1 on
every surface). `primary` is a fill under `ink`. In light it is too pale for text or a thin icon: use `action`.

Contrast uses WCAG relative luminance. The minimum is the lowest across backdrop, panel, tile, raised, hover and selected.

| Ink | Dark | Light | Lowest contrast, dark · light | Use |
| --- | --- | --- | --- | --- |
| text | #F2F2F0 | #1A1B1D | 13.00 · 13.65 | Reading, titles |
| secondary | #B5B7BC | #44464B | 7.26 · 7.48 | Context, interface icons |
| muted | #9497A0 | #595C62 | 4.99 · 5.31 | Metadata, hints, idle |
| action | #FF7952 | #A53414 | 5.63 · 5.36 | Waiting decision, focus ring |
| working | #66DBB0 | #076448 | 8.55 · 5.69 | Success, done |
| doing | #89B5FF | #2359A1 | 7.02 · 5.52 | Work in progress |
| attention | #F4C36D | #795000 | 8.93 · 5.62 | Waiting, needs lead, near a limit |
| review | #C5A3FF | #6937A4 | 6.98 · 6.20 | Review |
| danger | #FF8791 | #AD203B | 6.33 · 5.46 | Failure, interruption, destructive action |
| primary / ink | #FF7952 / #0E1013 | same | 7.36 | Primary button and its text |
| primaryHover / ink | #FF997A / #0E1013 | same | 9.15 | Hovered primary button |

Say who or what is blocking work. Keep failures distinct from usage warnings and idle or disconnected sessions.
Keep permission settings separate from integration and push approval. The older names (`chrome`, `popover`, `border`,
`input`, `dim`, `accent`, `ansi1…6`, `ansi9`) are aliases of these roles. Do not use them in new code.

## Type and geometry

Use Helvetica Neue, Helvetica, Arial, then system sans for UI. Use Menlo, Consolas, then system
monospace for code, paths, branches and commands only. IDs, counts, times and percentages use the UI font in right-aligned
boxes of a fixed width. GPUI accepts one family per `font_family`, so `t.type.ui` and `t.type.data` select an installed
font once, with Herdr's fonts as fallback. Honor the editor font size.

| `type` | Size / line | Weight | Use |
| --- | --- | --- | --- |
| title | 20 / 28 | 600 | Ticket title, question |
| section | 15 / 22 | 600 | Section of a page or of Settings |
| body | 14 / 22 | 400 | Description, question context, comment |
| control | 13 / 18 | 400 or 500 | Rows, buttons, inputs, menus, the bar |
| small | 12 / 16 | 400 | Metadata, IDs, counts, hints |
| micro | 11 / 14 | 400 | Key caps and tab badges only |
| code | 13 | 400 | Code in the editor. 12 in metadata |

`spacing` is 2, 4, 6, 8, 12, 16, 24, 32. `radius` is 4 for a mark, 6 for a control or a row, 8 for a card or a menu,
10 for a panel, 12 for a dialog. `size` holds the fixed heights and widths: `size.row` 36, `size.compactRow` 32,
`size.group` 32, `size.menuItem`, `size.property` and `size.input` 28, `size.viewHeader` 44, `size.filterBar` 36,
`size.paneHeader` 36, `size.pageMax` 1200, `size.readMax` 720, `size.properties` 264,
`size.peek` 440. A button is 28 px tall (`buttonSize`), a small one 24. Every pointer target is at least 24 × 24.
Only a menu, a dialog, a toast and a dragged card have a shadow: `shadow_lg()` with a 1 px `stroke`.
Keep the installed version in muted 11 px type beside the update action at every width.
Truncate it if needed and keep the full installation details in its tooltip.

Tech lead, Dev team and the side panel each start with one line of `size.paneHeader` (36 px) and a bottom rule. Herdr's own pane title
names the pane, so the line starts with what matters: the state of the lead, the number of devs, the tabs of the panel. A dev is a row of
`size.devRow` (52 px). In Brief, both native terminal titles use the same lift
from minimum height. Resize the existing split in two steps to keep the lead attached.

## Components

Import everything from `./components.js`. The code is in `icons.js`, `controls.js`, `menu.js`, `rows.js` and `keys.js`, and
`scripts/ui-sandbox open gallery` shows each one in each state. A component takes `(t, view, id, …)`: `t` from `directorTheme(cx)`,
the view that owns its focus and hover, and an ID unique in that view. Callbacks of a control take `(event, cx)`, those of a choice
`(value, cx)`.

A view that uses them does four things. Focus handles, fields, lists and the router are made in `init` or in an event, because
Herdr refuses to make them during a render. `syncControls` gives a handle to each control just drawn. `releaseControls` frees all.

Herdr gives a handle or a field to the view whose event makes it, and frees it when that view closes, whoever draws it. The other view then
says "this input state has been released" and never draws again. So a view makes what it draws in its own events and timers. A dialog
that needs something from the bar goes through `goTo` or `openItem`, which leave the work to the bar's own timer. A task woken by a
promise that another view settles works for that other view too. The handles of menus and popovers are made by `initControls`, so any
view may open one.

```js
init(cx) {
  initControls(this, cx, [], true);
  this.title = createInput(this, "title", { placeholder: "Title", onSubmit: (words, cx) => this.save(words, cx) });
  this.list = createList(this, "tickets");
  this.keys = keyRouter(this, cx, { list: () => this.list, page: { c: cx => this.create(cx), s: cx => openMenu(this, "status", cx, { back: this.keys.handle }) },
    global: { "mod-k": cx => openCommands(this, cx, { back: this.keys.handle }), "g b": cx => this.go("board", cx) } });
}
render(cx) {
  const t = directorTheme(cx);
  const page = this.keys.root(v_flex().id("page").relative().size_full())
    .child(rowList(t, this, "tickets", { … })).child(toastLayer(t, this)).child(this.keys.hint(t)).child(commandMenu(t, this, { commands }));
  syncControls(this, cx);
  return page;
}
close() { releaseControls(this); }
```

| To show | Use | Example |
| --- | --- | --- |
| A status | `statusIcon`, `statusName` | `statusIcon(t, "doing", { pct: 60 })` |
| A priority | `priorityIcon`, `priorityName` | `priorityIcon(t, "high")` |
| A measured share | `gaugeIcon` | `gaugeIcon(t, 34)` beside `34%` |
| A mode of Autonomy | `modeIcon`, `modeInk` | `modeIcon(t, integrationOf(lead))`, `modeIcon(t, decisionLevel(lead))` |
| Any other icon | `uiIcon` | `uiIcon(t, "filter", 14, t.muted)` |
| Text of the scale | `text` | `text(t, "Saved", "small", t.muted)` |
| Children on one line | `line` | `line(6).child(icon).child(words)` |
| A button | `button`, `smallButton` | `button(t, this, "save", "Save", click, "primary", icon, { loading })` |
| An icon button | `iconButton` | `iconButton(t, this, "more", uiIcon(t, "more"), "More", click)` |
| 2 or 3 choices | `segmented` | `segmented(t, this, "layout", { label: "Layout", value, options: [{ value, label, icon, color }], onChange })` |
| More choices | `select` | `select(t, this, "model", { label: "Model", value, items, onPick })` |
| On or off | `toggle`, `checkbox` | `toggle(t, "wake", "Wake on events", on, change)`, `checkbox(t, this, "all", { label, checked, onChange })` |
| A field | `createInput`, `input`, `textarea` | `input(t, this, "title", { label: "Title", icon: "search", error })` |
| A line of settings | `settingGroup`, `settingRow` | `settingGroup(t, "Lead", [settingRow(t, { label, hint, control, saved, error, narrow })])` |
| A page that scrolls | `scrollPage`, `settingRows`, `boxRows`, `spaced` | `scrollPage(id, scrollHandle, [title, settingRows(t, "Lead", rows)], { max, pad })`. `Tab` brings the row of a control into view, so give the rows as lists, not inside one element. `spaced(8, rows)` is a list with a gap |
| Another part that scrolls, such as a column or a panel | `followTab` | `.track_scroll(handle).overflow_y_scrollbar().children(followTab(handle, rows))`. The same for `Tab`. `rows` are all its children |
| A menu | `menu` | `menu(t, this, "status", { label: "Status", items, onPick, trigger: toggle => button(t, this, "status", "Status", toggle) })` |
| A small panel | `popover` | `popover(t, this, "display", { label, trigger, content: close => … })` |
| A property | `propertyRow` | `propertyRow(t, this, "priority", { label: "Priority", icon, value, empty: "Set priority", items, onPick })` |
| Every command | `commandMenu`, `openCommands` | `commandMenu(t, this, { commands: () => [{ id, label, section, keys, run }] })`. `popup: true` in a low pane such as the bar: it hangs under it |
| A long list | `createList`, `rowList` | `rowList(t, this, "tickets", { items, checks: true, onOpen, row: ticket => [cell(48).child(…), rowTitle(t, ticket.title)] })` |
| A few rows | `row`, `cell`, `rowTitle`, `rowText` | `row(t, this, "dev-1", { onOpen, label: "Mia" }).child(rowTitle(t, "Mia"))` |
| A group title | `groupHeader` | `groupHeader(t, this, "doing", { icon, label: "Doing", count: 4, open, onToggle, onAdd })` |
| A board card | `card` | `card(t, this, "T-6", { active, checked, onOpen, label })` |
| A label | `labelChip`, `labelDot` | `labelChip(t, { name: "backend", color: "#5B8DEF" })` |
| A shortcut | `keycap`, `keyText` | `keycap(t, "mod-k")` |
| The title of a page inside another one | `crumbs` | `crumbs(t, view, id, "Board", "T-11", back)` |
| Nothing yet | `emptyState` | `emptyState(t, { icon: "board", title, text, action, keys: "c" })` |
| What just happened | `showToast`, `toastLayer` | `showToast(this, cx, { text: "T-6 moved", action: { label: "Undo", run } })` |

- **Buttons.** One `primary` a view, else `secondary` (default) or `ghost`. `danger` is outlined, and `danger-solid` is for the step that
  confirms. No click means disabled: say why in `tip`.
- **Menus.** The `trigger` has the ID of the menu. Without a `trigger`, the menu opens where it is drawn, from `openMenu`. An item is
  `{ id, label, icon, hint, checked, keys, danger, disabled, tip, keywords, run, items }` or `"-"` for a line, and `items` opens a second level.
  More than seven items get a search field, `multi` keeps the menu open, and `loading`, `error` with `onRetry` and `empty` have their own look.
  One menu is open at a time, over one popover at most. The keyboard goes back to the trigger, or to `back`.
  For names offered while the user types, open it with `beside: true` and `search: false`: the field keeps the keyboard and gives `menuKey` its arrows.
- **Escape in a dialog.** Herdr hears it first and closes the dialog. `escapeMenus(root, [view, part], back)` around the root, which needs an `id`, closes an open menu or popover before that, or calls `back(cx)`.
- **Lists.** `items` is flat: rows `{ id, … }`, and group headers `{ group, label, icon, count, open }`, with the rows of open groups only.
  `action: "OK to all"` puts words at the end of a header in place of the +, and `onAdd` gets the click. Put the same action in Cmd K.
  Only the rows on screen are drawn, and Herdr refuses a handler or a focus handle inside them: `row()` returns plain cells, and the
  list reports `onOpen`, `onPeek`, `onMenu`, `onToggle` and `onAdd`. Draw menus for the row under the cursor with `menus: [menu(…)]`.
  `onOpen(id, cx, click)` also says how far the click was from each edge (`click.right`, null from the keyboard): a row can draw
  `switchMark(t, on)` or an icon at its end and act on it. Give the same action a key and a place in the menu of the row.
  `list.targets()` gives what a letter acts on: the checked rows, else the one under the cursor. `fit: true` is for a short list in a page that scrolls.
  With a part beside the list that shows one row, pass `selected`, and `onMove` to follow the cursor.
  A board feeds the same list with `list.set([[ids of a column], …])` and sets `list.on = { open, peek, move }` itself.
- **Keys.** A key goes to an open menu, the focused control, the list, the page, then `global`. A chord is `c`, `shift-f`, `mod-k`
  (Cmd on macOS, Ctrl elsewhere), `escape`, `?` or `g b`. Letters do nothing while typing. A dialog in the page passes `dialog: () => map or null`
  and mutes the rest. Call `this.keys.focus()` from an event or a timer when the page appears. `quiet: true` is for a bar beside a terminal.
  `part: () => object` names the object that draws the page when it holds its own menus, fields and toast.
  In a window of its own, such as Settings, add `.tab_index(0).tab_stop(false)` to `keys.root(el)`: the first `Tab` then stays in it.
- **Beside a terminal.** Pass `quiet: true` to `button`, `iconButton`, `menu` and `popover` in a pane of the Director tab. A click on the button leaves the
  keyboard where it was. A menu takes it while it is open, then gives it back to the pane that had it. `segmented` and `row` are always quiet.
- **Fields.** A field drawn by hand goes in `typing(view, element)`, or its letters run the shortcuts of the page.

**A page** (`shell.js`, `commands.js`). The shell draws the bar, the keyboard, the command menu and the project menu. Overview is the tab with its
terminals. Any other page is the bar's own pane, zoomed over them (`pane.zoom`): `goTo(page, cx)` asks for it, and `page` follows the zoom Herdr
reports, so its chip, its key or a restart never leave the bar and the window on two pages. While a page is open, nothing is split, resized or
read for the terminals behind it: `followPage()` catches up on return and gives them the keyboard. Herdr fades a pane without the keyboard, so the
shell fades the bar as much on a page: the bar has the same pixels everywhere, apart from the highlight.
**The loading screen** (`cover.js`). The user never sees a pane appear, move or change size. `startCover(view, cx)` covers the Director tab, `follow()` takes
the screen away once the build has ended and the bar, both headers and the side panel have their first content or error. There is one loader,
`renderLoader`: do not draw another, and do not write "Loading…" in turn in each pane of a tab that opens.

- The bar draws it in a `Popup`, from its own corner, so it goes with the tab and nothing is left after a reload. `openOverlay` cannot be placed exactly on a
  tab. A zoomed bar cannot hide the build: Herdr refuses `pane.resize` behind a zoom.
- Its size is the window minus what Herdr draws around the tab. `around()` adds that up from the tree of `layout()`, zoom, sidebar and other layouts included, and
  `measureTab()` corrects it once the bar is alone in the tab. If a neighbor has no fixed size and nothing is measured, there is no screen: never draw over Herdr.
- That layer is above Herdr's dialogs too. While one is open (`herdr-app status`), on a page or behind another tab, it is not drawn and its time does not count.
  A notification of Herdr only takes its own corner, at the bottom right: the screen stays on the rest (`TOAST`).
- It stays 0.4 s at least and 25 s at most, and 3 s at most for the first content. An error takes it away at once, and only the user's **Reset the layout** brings it back.
  Herdr stops a timer whose turn throws without a word, and its `is_done()` stays false: the build catches its own errors.
- Splitting a pane gives it the keyboard. `holdKeyboard()` gives it back to the bar, and the last step of the build to the lead.
- A new part of the tab that loads something says so in `content()`.
- It is for the whole tab only. **Hiding the Inspector** shows no screen: `hideFiles()` moves the border of the lead, then closes the pane, in one visible move.
  **Showing it** makes the header of the devs again, because Herdr splits a pane only right or down. That is seen, so the screen stays for about a second, and it says
  "Opening the Inspector…" without a phase. `ensure(…, { panel: true })` skips every other step. For another small change, first look for one clean move.

A page is a line in `appPages` (`commands.js`), its name in `boardPages` (`director.js`) and its content in `renderPage()` (`main.js`).
A page that is not in `boardPages` is listed nowhere.

```js
return pageFrame(t, this, {                       // also draws the toast of this
  header: viewHeader(t, this, { count: "4 teammates", back: null, left: [], right: [iconButton(…)] }),
  filters: null,                                  // a 36 px line, only when there is something in it
  body: this.list(t), side: this.editor(t),       // side: a panel at the right
});
```

`viewHeader` is 44 px, under the bar. It has a `title` only when it says more than the bar does, such as a detail with a way back. The object of a
page finds the Herdr view through `this.owner`, which has one router, `owner.keys`. The object of a page answers it with optional methods: `pageKeys()` a map of chords, `pageList()`
the list on screen, `pageDialog()` the keys of an open dialog or null, and `pageCommands()` its commands, such as **This ticket**.
`mod-k`, `?`, `C` and `G` then a letter belong to the shell. Every other action goes in `commands.js` once: menus, shortcuts and tooltips read it there.
A page of Settings goes in `SECTIONS`, in the category where a person looks for it, and the words of its rows in `findable`, for **Search settings**. A category
mixes scopes, so the line under the title says it: a page for every project is in `EVERY_PROJECT`.
Settings → Keyboard is a written table (`SHORTCUTS`): a test compares it with the keys the pages listen to.

A child is an element used once, a string, a number or an entity. `child(null)`, or a condition left in a child, replaces the
whole view by an error line in Herdr: use `.when(…)` or `.children([…].filter(Boolean))`. In the tests, build the fake elements
with `strict()` of `tests/helpers/strict.mjs`: it refuses what the window refuses.

The rest is smaller:

- `directorIcon(t, name, color, size)` is `uiIcon` with an older order of arguments.
- Use `pressable(t, view, element, id, click, name, rounding)` to make any other element with an ID a button:
  a card, a row or a chip. It adds the click, tab stop, focus ring, Enter, Space and the spoken `name`. A
  click on it never takes the keyboard from a terminal: the focus handle is on a child without a size.
  Never put `track_focus` on the element itself, and never call `on_click` alone: a test fails when a
  Director view draws a control without a focus handle.
- `badge(t, text, color)` is for metadata, `data(t, value, size)` for metrics and `card(t, selected)` for a group.
- A dev is written **Dev #2**, or by the name of the teammate it runs as. Never pad the number.
- `ago(at)` of terms.js writes every moment (`just now`, `5 min ago`, `2 h ago`, then `Dec 8`), `dateTime(at)` the exact one for a tooltip,
  and `duration(minutes)` every length (`42 min`, `1 h 46 min`). A shortcut in a tooltip is in brackets: `Search (/)`.
- `avatar(t, { id, name, avatar }, size)` draws a teammate's picture, a shipped character or their initials.
  `image()` cannot crop, so the Team page cuts a photo to a square in `data/director/team-drafts/` before saving it.
- A picture of a conversation (`picture` in `a2a-talk.js`) keeps its proportions, is never larger than it is, and a click shows it whole. `fitted` gives its
  size: a very long one shows only its start, large enough to read. A file that is not on this computer is one line, with a button that says what the click does.
- A mode of Autonomy has one drawing everywhere: the bar, its menu, Settings, I'm away and the command menu. The icon and the word are in
  `INTEGRATIONS` and `DECISION_PRESETS` (`common.js`). Local is a laptop, Ask a question in a bubble, Auto push an arrow in a full circle.
  Cautious is a hand, Product a box, Free a lightning bolt, Custom a checklist. A mode that goes ahead without asking (`alone`) is `attention`, and its
  drawing is full, except Custom, which is amber only with a sensitive decision. Branches and Open PR/MR change no icon: the tooltip and the menu
  say them. Two arrows to the right (`fast-forward`) have one meaning: a session that runs commands without asking. They are `secondary` in the lead's
  header and `muted` on a dev, never red or amber: the user chose it, nothing is wrong. The header adds **Auto-approve**, the word of Settings, when
  there is room. The agent's name goes before that word, the model after it. The arrows always stay.
- Use `engineIcon(t, engine, size, tint)` in compact rows, with `t.secondary` as the tint in a list or a header. Claude Code uses the coral asterisk, Codex the
  blue slashes, Antigravity the amber sparkle and other or unknown engines the purple grid. An added agent takes
  Herdr's own icon when it has one, else a gray grid.
  Resolve the engine from session status, then the terminal label. Never infer it from the dev
  number or a role default. Resolve the live number before the saved ticket number.
- `statusIcon(t, state)` turns in small steps while a dev works, which costs little, and names its state for a screen reader. Use `progressBar(t, percent, color)`
  for measured 0–100 progress and pair it with the numeric value.
- A pull request or an issue has one look, in `ticket-request.js`: an icon for its state, its number and the state in words. What needs somebody comes first: conflict, checks
  failed, changes asked, then draft or open. Without room the unread count goes first, then the state. A chip on a card or a row takes no handler: its page finds
  it under the pointer with `chipAt`, and the menu of the ticket has the same action for the keyboard.
- A ticket for work asked on Discord, Slack or Telegram has one more chip of the same kind, **A2A** with two opposed arrows. A conversation is not a ticket: it shows on the **A2A** page.
  The conversation and the reply with **Send**, **Edit** and **Discard** are in `a2a-talk.js`: use them on every screen that shows one. Words from outside go through `plain` or `oneLine` of `chat-model.js`, then `text()`. Never draw them as Markdown, a link or a command.
- What a connection may do is one choice, its mode, with a whole sentence for each, like **Integration**. A right is never only a switch.

## Interaction and verification

`hover(t, element, view, id)`
cross-fades a background layer over 80 ms. Add the layer before the content. Retain the
terminal's shortcuts. Use `transition(t, element, property, timing)` with `view` (120 ms)
for a change of view, `drawer` (160 ms) for opening, `move` (180 ms) after saving a move and
`confirm` (240 ms) for confirmation. Keyboard actions, focus and selection are instant, and a page change does not animate. Preserve the previous context on Escape and keep scroll
position on a move. The design curve is cubic-bezier(0.2, 0.8, 0.2, 1). GPUI supports named
easings on opacity, width, height, left and top. Use ease-out for transitions and ease-in-out
for loops. Native spring is available for those same properties.

Set `"reduced_motion": true` in Herdr's `data/director/config.json` and reload Director for
immediate end states and static signals. This GPUI version exposes no motion preference.
Always keep labels and contrast. Test both appearances with `scripts/ui-sandbox open gallery`
after starting the sandbox, then toggle **Motion on** to preview reduced motion.
Run `node --test tests/director.test.mjs tests/ui.test.mjs` to check contrast, symbols, typography, native policies, menus, lists and keys.
