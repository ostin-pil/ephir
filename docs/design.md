# Design

**The app is a local web page over a project's own documents, which links every inspiration, ruling, section, brief, session and asset into one graph you can walk.** It reads what other tools own and never writes it. What it writes is its own data, kept in a store outside the project. Its core works for any project. Anything specific to one project, such as a game's characters, is an extension.

First written 2026-12-18, from a brainstorm with the owner of the first project to use it, a game. The owner's words are quoted where they set a requirement.

## What it must do

- **Link everything a project decides with where it came from and what it made.** A ruling points back to the inspiration behind it and forward to the assets it shaped.
- **Be visually rich in both senses:** pictures (images, models that turn, a board) and structure (a graph, a trace, a timeline).
- **Read, never write, what another component owns.** The owner: *"it should be an app that can write its own data, it is not to change the inbound data flows"*. The inbound flows are the documents, the decision log, the asset ledger and git.
- **Keep a universal core, with extensions on top.** The core is the entry page, the trace, the graph and the timeline. Extensions add views such as hubs and a board.
- **Hold nothing of any project's in this repository.** It is public. Tests and screenshots use a made-up demo project.

## The model

**Everything is an entry or a link.**

An **entry** has an ID, a kind, a title, the place it was read from (file and line range, or a ledger record), its text, a date if it has one, a status if it has one, and its media (pictures, models).

A **link** joins two entries. It has a relation, the evidence (file, line and a short quote), and where it came from: read from a source, or stored by the app.

| Kind | Read from | ID |
|---|---|---|
| inspiration | a register page, one heading or table row per work | `I-01` |
| ruling | a decision log, one bold-numbered entry each, with its status | `D-012` |
| section | any document, one heading each | path and heading |
| brief | a queue page, one entry each | `B6` |
| session | a session log, one file each, with its commits | `session 9` |
| asset | a klin ledger, one record each, with its files and the models that made it | record ID |
| commit | git | short hash |
| file | anything a link names by path | path |

Relations come from what the text says. `take`, `flip` and `leave-alone` come from tags such as `(take from I-03, A Film)`. `mentions` comes from a bare ID or a path. `made-by` and `derived-from` come from a ledger. `in` joins a section to its page and a commit to its session. `supersedes` joins a ruling to the one it replaces. A project can name more relations.

## Where entries and links come from

**A source is an adapter, and a project lists its sources in a manifest kept in the project.** The manifest is input like everything else in the project, so the app reads it and never edits it. It names each source's kind, its paths and the patterns it reads: ID shapes, the tag grammar, heading levels, a status word list.

The first adapters:

1. **Markdown pages:** headings make sections, and ID patterns, tags, Markdown links and paths make links.
2. **Registers and logs:** a register makes one entry per row or heading, and a decision log one entry per numbered heading, with its status from the heading's words.
3. **Session logs:** one entry per file, with its date, its branch and the commit hashes it lists.
4. **A klin ledger** (`ledger.jsonl`): one asset entry per record. Its paths become media, and its models and `derived_from` become links. The format is stable and line-per-record, so it is read directly, with no import of klin.
5. **git:** commit dates, authors and the files each commit touched, so a timeline has dates for everything.

Session logs and git are read since session 6. A `session-log` source makes one `session` entry a file, its ID from the file's name (`2026-11-02_session_9.md` is `session 9`, a suffix such as `_audio` makes `session 9 audio`) or else from a first heading `# Session 9: ...`, its date from the name or a `Date:` line, and its commits from the hashes that open the lines under a heading that says "Commits". Everything else a log says is a mention: a log reports that a ruling superseded another, it doesn't make it so. A `git` source runs `git log` in the project's folder (read-only, with an optional `limit`, default 2000, and optional `paths`) and makes one `commit` entry a commit, `in` the session whose log lists it, and `touches` the entries its files already are: a page, or the asset whose file it is. It makes no entry for a file nothing else names. Commits stay off the canvas, since a project's history runs to thousands, and the trace doesn't follow `touches`: a commit changed a file without being where it came from. A project in a subfolder of its repository reads only the commits under that folder. A project in no repository at all is not a problem: the timeline goes by the pages' own dates and by what ephir has seen (below). Each git call costs 30 to 75 ms on Windows, mostly in starting the process, so reading git takes two: one `rev-parse` for the repository, its prefix and HEAD, and one `log`. A log is fixed by the HEAD it was read at, so a rebuild with HEAD where it was keeps the last log and makes only the `rev-parse` (session 8).

**Obsidian wikilinks are one more pattern,** `[[target]]` and `[[target|text]]`. The first project ruled for plain IDs, and asked that other ways of tagging be explored. A wikilink parser lets a project mix them, and a page can use both.

## What the app writes

**Its own data, in a store of its own, outside every project.** For example: `%LOCALAPPDATA%\ephir\<project>\`, a git repository of JSONL files, one record a line, as klin's store is. Keeping it outside the project keeps the project's checkout clean, which matters where a merge refuses a dirty tree.

What it holds:

- **Notes** on any entry, in Markdown.
- **Links the owner adds by hand,** with a relation and a reason. They show apart from links read from a source, and the app offers to turn one into a tag the next session writes. It never writes the tag itself.
- **Layouts:** where nodes sit on the graph and cards on a board.
- **Saved traces and views.**
- **Each extension's own data,** in a namespace of its own.

Every write goes through one store module, which is the only code that opens a file for writing. A test walks every other module and fails if one does.

Built so far (session 2): `src/store/store.ts` finds the folder (`%LOCALAPPDATA%\ephir\<project>-<hash>\` and its macOS and XDG equivalents, or `--store`), and its first contents are a cache: thumbnails of the project's media at 64 and 256 px, kept by a key of the file's path, size and modification time. The server makes picture thumbnails with sharp. A model's still is drawn by the page, in a worker, and sent to `POST /api/thumb`, the server's first write route, which needs the token `/api/project` hands the page. The cache is not under git and can be deleted at any time.

Hand placement is the store's first data of the owner's own: `placement.jsonl`, one record per frame or card placed by hand, sorted, rewritten whole on each change. A frame's record is where its anchor sits; a card's is its offset from its frame's anchor, so it follows the frame, and it counts only while the card is still in that frame. The layout applies the records over its own and grows a frame to hold a card dragged out of it (`src/placement.ts`). Records whose frame or card has gone are kept, in case it returns, and counted in the project's problems. The page sends changes to `POST /api/place`, with the token, and draws the frames the server answers with. The store is not a git repository yet.

The automatic layout is kept too, so the board holds still as the project grows (session 4): `layout.jsonl` records where the layout put each frame, before any hand placement, and its size then, and for each card the column it sits in and its order there. The layout starts from those records. A new card goes to the foot of its frame's shortest column, and a frame that has grown enough gains a column on its right; a new frame goes on a shelf below everything on the board, including frames moved by hand and the places of frames that have gone. Nothing already laid moves unless a frame grows into it. Records of a frame or card that has gone are kept, so a file that comes back after a branch switch gets its old place. The server writes the file whenever what it laid changes, and the palette's "Lay the board out again" (`POST /api/relayout`, with the token) forgets it and lays everything out fresh, keeping hand placement.

Session 7 kept the board tidy as it ages. A frame that has grown since it was laid makes room: a frame laid below it, across their shared width, moves down until the gap between them is what it was (or the layout's own gap, if that is less), and a frame laid to its right moves across the same way. A frame that moves makes room in turn, so a column of frames moves together, and the slack a shorter frame left above the next shelf is used up before anything moves. Nothing moves up or left, and a frame placed by hand neither pushes nor is pushed; overlapping one is still allowed. The places of frames that have gone move with the rest, so a returning file lands clear. Those records no longer last for ever: each carries the day the layout first missed it, and it's dropped once it has been gone 30 days (`KEEP_GONE_DAYS` in `src/layout.ts`). A file back after that is laid out as new. Hand placement, notes and hand links are the owner's own work, so they're never dropped this way, and `seen.jsonl` is history, so it keeps what has gone as well.

Notes and hand links came next (session 5, `src/annotations.ts`). `notes.jsonl` holds one note per entry, in Markdown, with the time it was last written; a blank note removes the record. `links.jsonl` holds each hand link's two ends, its relation (a short lower-case word, never `in`) and its reason, one record per ends and relation, so setting a link again replaces its reason. The server lays hand links over the graph it read from the project as links with the origin `store` and no evidence (`withHandLinks` in `src/graph.ts`), so the trace and the canvas follow them like any other, and lays them over again after every rebuild. The entry page and the inspector show them apart from links read from a source, under "Linked by hand", each with its reason, and the note sits beside them. `POST /api/note` and `POST /api/link` keep them, with the token; the second answers the board's new links, so the canvas redraws without loading again. A new hand link must join two entries the project defines. A note or hand link whose entry has gone is kept, in case it returns, and counted in the project's problems; a hand link whose source has gone is left off the graph, and one whose target has gone shows as unresolved. The app does not yet offer a hand link as a tag for a session to write.

## The core views

**The canvas comes first.** The owner asked for a Miro-like board as the main view, with grids and tables second; `docs/research/canvas-first.md` is the research behind how it is built. Every view shares one selection and one filter, so a card, a row and a tile are the same entry.

1. **The canvas.** Every entry on one board. Each page is a frame and the entries read from it are cards inside, in source order. What a card shows follows its size on screen: a block of its kind's colour from afar, a title line closer, the full card (kind, ID, status, title, picture) when it can be read. Links are drawn for the selected card, styled by relation, and for the hovered one in grey; everything else fades rather than hides. All links at once are one key away, and look like what they are: a hairball.
2. **The inspector.** A panel docked beside the canvas or the table, showing the selected entry: its text, its picture, and its links, each of which selects and flies to its target. A target kept off the board (a commit) is selected on the timeline instead, as it is from the palette. It never opens on hover.
3. **The entry page.** One entry in full: its text, its media (models turn), and every link both ways with its evidence. The inspector and the canvas open it; Back returns to the board where it was.
4. **The table and the pictures.** The same entries as sortable rows, and the entries with pictures as a wall. Filtering one filters all.
5. **The trace.** From any entry, the chain back to the inspirations it comes from and forward to the assets it shaped, drawn on the canvas as a lit path. Every relation points from the later thing to the earlier, so the trace walks links out of the entry to go back and links into it to go forward, and never turns round: a ruling that takes from the same inspiration is a sibling, not part of the trace. A tag or a ledger field names lineage outright and is always followed. A bare mention is followed from the entry itself, and after that only along the order inspiration, ruling, brief, asset; a section or a session it reaches ends the walk there. Following every mention lit as much as 70% of the 10,000-entry scale demo from one ruling; with the rule the largest trace there is 337 entries (a maker and everything it made) and the median is 6. The trace narrows the table and the pictures as a filter does, and shows in the filter bar until cleared.
6. **The timeline.** Rulings, sessions, assets and commits by date, in lanes by kind, with a ruling's status changes along it.

The graph and the board this design first listed are now two zoom levels of the canvas: far out it is the graph, close in on pictures it is the board.

The timeline is built (session 6). An entry's date is the one the project writes; an entry that writes none is dated by the first commit whose version of its page has it. That history comes from git: every committed version of each register and decision log (up to `historyLimit`, default 500, a page, among the commits the git source read), all read in one `git cat-file --batch` and parsed the way the index parses the page now, gives each entry its first appearance and every change of its status. The server parses each version once and keeps it, so a new commit costs one more parse.

ephir also keeps its own record, `seen.jsonl` in the store (`src/seen.ts`). Each time the server reads the project it notes any entry it has not seen before and any status that changed since it last looked. The first read notes every entry as `present`, which dates nothing: it was there before ephir looked. After that a change is dated by its page's modification time, which is when it was made if the server was running and the best evidence there is if not, never before the entry's previous record nor after now. Where git knows an entry, git's history wins, and the record dates only what changed since the last commit, so that date holds still across rebuilds. Where git doesn't know it (no repository, a page not yet committed, a kind git's history does not read), the record is its history, from the day ephir first opened the project.

On the page, each kind is a lane. A ruling, brief or inspiration is a line from when it was first seen to its last status change, with a mark at each change: filled once settled (accepted, done), hollow while open (proposed), struck through once superseded or rejected; the line between two marks takes the weight of the status it held. A session is a bar over the commits it lists, a commit a tick, anything else a dot. Rows are packed once, at the whole-range zoom, so zooming never shuffles them. The timeline shares the filter, the trace and the selection; selecting an entry rings what it links to, so a session lights its commits. A commit found in the palette, or followed from the inspector, opens the timeline with that commit selected and in view (session 8), and an entry's page offers "Show on the timeline" when it has a place there; `#/timeline?focus=<id>` does the same as a link. An entry with no date of its own is dated by its earliest change; one that has none stays off the timeline and is counted as undated. Sections, files and makers have no date of their own and stay off it.

**Rules the views keep,** from the research: positions never change on load and hand placement will always win; hue marks only kind, always beside an icon or a name where there is room for one, and how full the hue is marks what is lit (see "The Blocks look"); what is chosen is marked by ink, not a hue of its own; status is shown by weight, border and strike-through, not hue; links are neutral until selected, told apart by line style; keyboard actions are instant, interface motion 120 to 180 ms, camera moves under 400 ms and stopped by any input; and every command is in one registry that feeds the shortcuts, the palette (Ctrl/Cmd+K) and the `?` help.

## The Blocks look

The owner chose this look in December 2026 from four directions tried as clickable mock-ups, and it is being built in steps. Each entry is a block filled with its kind's colour, and there is one rule for how full that colour is: **a lit entry has its kind's full colour, and every other entry waits in the same hue paled.** So a board of ten thousand entries is calm until something is lit, and what is lit is found at any zoom.

What lights a card is the selection (the card and its neighbours), a filter (what matches it) or a trace. A card on the trace is also outlined in ink and joined by the trace's lines. The outline always means the trace, so once ranges come the two can be shown together: filled is what changed, outlined is the trace.

Colours are written once, in `web/style.css`, each as a `light-dark()` pair: a fill, a pale and a tone (the hue as text or a line) for each kind. What is drawn on a canvas asks for them by name through `web/theme.ts`. The system's light or dark is followed until the reader picks one with the button or the D key, and the choice is kept in the browser. The seven hues met on the canvas were picked by searching for ones that stay apart under protanopia, deuteranopia and tritanopia, since far out colour is all there is. `test/colours.test.ts` checks that, and that text is readable on every ground it is put on.

Built so far: the colours, both themes, and lighting on the canvas (session 10); the tiles and the zoomed-out view (session 11).

**Tiles and the zoomed-out view.** The board is seen from three distances, and three buttons under it (also in the palette) fly between them: the whole project, its pages about the selection, and its entries close enough to read. Close in, a tile's words grow with the board, so a card reads as one object: its icon, ID and status along the top and its title large at the foot, or for a card with a picture, the picture inset in the card's colour with the title on the band below. From the size where titles appear (60 px a card), the selection's and the trace's links run behind the cards, which stay opaque when faded, so a link never crosses a title. Below that, links run over the cards, and a card on the trace stands on a halo of its frame's colour with an ink ring outside it, so the ring never covers the colour it marks. Far out (under 18 px a card) every lit card is drawn again no smaller than a few pixels, the selection the largest, so a lit entry is found however far out. A page too small on screen for its own title is named beside the board instead, at its own height; when a folder has three or more such pages they share one name, the folder's, at the height of their widest row, with how many of their entries are lit. Fitting the board keeps room on its left for those names when there are any. The face is Bricolage Grotesque, the one the mock-ups were made in, bundled with the page.

Decided and still to build, in this order:

1. **Date and range.** One date needle shared by the views shows the project as it stood on a day; a range shows what changed from one day to another, along with the selected entry's trace. Whenever a date is set the trace follows only entries that existed by then. A ruling is a bar for as long as it was in force, and one that supersedes it takes over its row.
2. **The catalogue.** A reading view with an index beside the entry, where entries are stacked as tabs from an icon beside their title. The stacked tabs are kept in ephir's store with the notes, so they survive a restart.

## Extensions

**An extension adds a view, may add entries, and owns a store namespace.** It is a folder with a manifest and a view module. It reads the same graph the core reads, through the same API, and writes only to its namespace.

The first:

- **Hubs.** A project names its hubs in its manifest: for a game, its characters, each with a name and aliases. A hub page gathers every entry that names the hub, grouped by kind: the inspirations, the rulings, the sections, the pictures and the models. On the canvas a hub can be a frame of its own. For a project built around a cast, it is likely the view opened most.

## How it runs

- **A local server** reads the project, builds the graph, lays it out, watches the files and rebuilds what changed, and serves the page. It binds to 127.0.0.1, refuses any other Host, and every write will carry the token the page was served with, as klin's desk does.
- **The page follows a rebuild** (session 9). The server counts the rebuilds that changed what the page shows (the entries and links read from the project, its problems, each media file's version, a failed read) and sends each on `/api/events`, a stream of server-sent events, with a name for the server's run so that a page outliving a restart takes the new run's token. A rebuild that changed nothing, such as a file saved unchanged, sends nothing. The page reads the site again; a board with the same cards in the same places of its columns, with only titles, statuses, places and links changed, is taken in place by the canvas, the table and the pictures. One with cards added or removed, or a picture changed, shows a notice offering to refresh, since every view counts cards by their place in the columns; the refresh keeps the view, the camera, the selection, the trace and the filter. The timeline reads its history again and keeps its zoom and scroll, unless it was showing the whole range, which it then shows again. An open entry page, the inspector and a lit trace are read again, except while the owner is writing a note or a hand link there, and a move being dragged or kept holds the board's update until it is done.
- **The stack, settled in session 1:** TypeScript end to end; the server runs from source under Node 24's type stripping; the page is built with Vite and uses no UI framework. The canvas is drawn with raw WebGL2 (two instanced draws: boxes and links), with a DOM overlay for text and pictures near the camera and flatbush for hit-testing. Tables use TanStack Virtual; three.js turns models on the entry page. The timeline is one 2D canvas, drawn whole on each change, since its marks number in the thousands at most.
- **Pictures and models on the canvas** are drawn by WebGL too, since session 2: thumbnails from the store in texture arrays, a 64 px tier for every card and a 256 px pool near the camera, one draw per array; model stills drawn in a worker; the hovered model turning live on the page. `docs/research/canvas-media.md` has the measurements.
- **Why raw WebGL2 and the grouped layout,** measured on a generated 10,000-entry, 30,000-link version of the demo (`scripts/demo-large.ts`, `scripts/bench-layout.ts`, `web/bench.html`):

  | Renderer, same scene | Frame interval p50/p90/p99 | Draw time p50/p90/p99 |
  |---|---|---|
  | raw WebGL2 | 3.3 / 3.4 / 3.5 ms | 0.0 / 0.1 / 0.3 ms |
  | PixiJS v8 | 6.6 / 6.7 / 13.3 ms | 2.7 / 3.7 / 6.7 ms |

  | Layout of every entry | Time |
  |---|---|
  | grouped, frames on shelves | 24 ms |
  | grouped, frames by force | 1.0 s |
  | d3-force over every entry | 19.6 s |
  | dagre, elkjs (layered) | over 90 s, stopped |

  Measured on one laptop with a fast GPU; run the bench on slower machines before relying on the margin. TanStack Table's core was tried and dropped: its version 9 needs a reactive store for vanilla use, more machinery than sorting and filtering ten columns by hand.

## Building it

1. **Index and the entry page,** over the demo project and then a real one: the Markdown, register, decision-log and ledger adapters. Done in session 1.
2. **The canvas, the inspector, the table and the pictures.** Done in session 1.
3. **The store:** hand placement on the canvas, done in session 2; notes and hand links, done in session 5; then saved views and traces, and the store as a git repository.
4. **The trace,** lit on the canvas. Done in session 3.
5. **The timeline,** with git and session logs. Done in session 6.
6. **The extension API, then hubs.**

## Open questions

- **Whether hand links should ever become tags automatically.** The ruling says the app never writes another component's data. So the answer is no unless the owner changes that. The app can still hand a session a list to write.
- **Several projects in one window,** or one project a window.

## Settled

- **The canvas is the main view,** with the table and the pictures second: the owner, 2026-12-19.
- **The name is `ephir`,** chosen by the owner on 2026-12-18 from `scripts/namegen.py`'s checks of variants of *efir*. It was free on PyPI, npm and GitHub that day.
