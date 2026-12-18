# Design

**The app is a local web page over a project's own documents, which links
every inspiration, ruling, section, brief, session and asset into one graph
you can walk.** It reads what other tools own and never writes it. What it
writes is its own data, kept in a store outside the project. Its core works
for any project. Anything specific to one project, such as a game's characters,
is an extension.

First written 2026-12-18, from a brainstorm with the owner of the first project
to use it, a game. The owner's words are quoted where they set a requirement.

## What it must do

- **Link everything a project decides with where it came from and what it
  made.** A ruling points back to the inspiration behind it and forward to the
  assets it shaped.
- **Be visually rich in both senses:** pictures (images, models that turn, a
  board) and structure (a graph, a trace, a timeline).
- **Read, never write, what another component owns.** The owner: *"it should
  be an app that can write its own data, it is not to change the inbound data
  flows"*. The inbound flows are the documents, the decision log, the asset
  ledger and git.
- **Keep a universal core, with extensions on top.** The core is the entry
  page, the trace, the graph and the timeline. Extensions add views such as
  hubs and a board.
- **Hold nothing of any project's in this repository.** It is public. Tests
  and screenshots use a made-up demo project.

## The model

**Everything is an entry or a link.**

An **entry** has an ID, a kind, a title, the place it was read from (file and
line range, or a ledger record), its text, a date if it has one, a status if it
has one, and its media (pictures, models).

A **link** joins two entries. It has a relation, the evidence (file, line and a
short quote), and where it came from: read from a source, or stored by the app.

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

Relations come from what the text says. `take`, `flip` and `leave-alone`
come from tags such as `(take from I-03, A Film)`. `mentions` comes
from a bare ID or a path. `made-by` and `derived-from` come from a ledger. `in`
joins a section to its page and a commit to its session. `supersedes` joins a
ruling to the one it replaces. A project can name more relations.

## Where entries and links come from

**A source is an adapter, and a project lists its sources in a manifest kept
in the project.** The manifest is input like everything else in the project, so
the app reads it and never edits it. It names each source's kind, its paths and
the patterns it reads: ID shapes, the tag grammar, heading levels, a status
word list.

The first adapters:

1. **Markdown pages:** headings make sections, and ID patterns, tags, Markdown
   links and paths make links.
2. **Registers and logs:** a register makes one entry per row or heading, and a
   decision log one entry per numbered heading, with its status from the
   heading's words.
3. **Session logs:** one entry per file, with its date, its branch and the
   commit hashes it lists.
4. **A klin ledger** (`ledger.jsonl`): one asset entry per record. Its paths
   become media, and its models and `derived_from` become links. The format is
   stable and line-per-record, so it is read directly, with no import of klin.
5. **git:** commit dates, authors and the files each commit touched, so a
   timeline has dates for everything.

**Obsidian wikilinks are one more pattern,** `[[target]]` and
`[[target|text]]`. The first project ruled for plain IDs, and asked that other
ways of tagging be explored. A wikilink parser lets a project mix them, and a
page can use both.

## What the app writes

**Its own data, in a store of its own, outside every project.** For example:
`%LOCALAPPDATA%\ephir\<project>\`, a git repository of JSONL files, one record a
line, as klin's store is. Keeping it outside the project keeps the project's
checkout clean, which matters where a merge refuses a dirty tree.

What it holds:

- **Notes** on any entry, in Markdown.
- **Links the owner adds by hand,** with a relation and a reason. They show
  apart from links read from a source, and the app offers to turn one into a
  tag the next session writes. It never writes the tag itself.
- **Layouts:** where nodes sit on the graph and cards on a board.
- **Saved traces and views.**
- **Each extension's own data,** in a namespace of its own.

Every write goes through one store module, which is the only code that opens a
file for writing. A test walks every other module and fails if one does.

## The core views

1. **The entry page.** One entry's text, its media, what it links to and what
   links to it, grouped by relation, each link with its evidence. Everything
   on the page is a link. This is the view the others open.
2. **The trace.** From any entry, the chain back to the inspirations it comes
   from and forward to the assets it shaped. For example: an asset, the ruling
   that set how it is made, the section that describes it, the inspiration
   behind that. It is also a path between any two entries.
3. **The graph.** Every entry as a node, coloured by kind, filtered by kind,
   status, date or a project's own fields. A node opens its entry page.
4. **The timeline.** Rulings, sessions, assets and commits by date, in lanes by
   kind, with a ruling's status changes along it.

## Extensions

**An extension adds a view, may add entries, and owns a store namespace.** It
is a folder with a manifest and a view module. It reads the same graph the
core reads, through the same API, and writes only to its namespace.

The first two:

- **Hubs.** A project names its hubs in its manifest: for a game, its
  characters, each with a name and aliases. A hub page gathers every entry that
  names the hub, grouped by kind: the inspirations, the rulings, the sections,
  the pictures and the models. For a project built around a cast, it is
  likely the view opened most.
- **The board.** A wall of every entry's media: plates, concept frames and
  models that turn, filtered by hub, kind or ruling. Cards can be arranged and
  grouped, and the arrangement is the extension's own data.

## How it runs

- **A local server** reads the project, builds the graph, watches the files
  and rebuilds what changed, and serves the page. It binds to 127.0.0.1 and
  every write carries the token the page was served with, as klin's desk does.
- **Models turn in 3D** in the page (three.js). Pictures need no network.
- **Recommended stack:** TypeScript end to end, a Node server, and the page
  built with Vite. The first build session confirms this or picks otherwise.

## Building it

1. **Index and the entry page,** over the demo project and then a real one:
   the Markdown, register, decision-log and ledger adapters.
2. **The trace and the graph.**
3. **The timeline,** with git and session logs.
4. **The store:** notes, hand links, layouts.
5. **The extension API, then hubs, then the board.**

## Open questions

- **Whether hand links should ever become tags automatically.** The ruling says
  the app never writes another component's data. So the answer is no unless the
  owner changes that. The app can still hand a session a list to write.
- **Several projects in one window,** or one project a window.

## Settled

- **The name is `ephir`,** chosen by the owner on 2026-12-18 from
  `scripts/namegen.py`'s checks of variants of *efir*. It was free on PyPI,
  npm and GitHub that day.
