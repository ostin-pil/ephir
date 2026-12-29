# ephir

*Ephir* is said like "ether" with an f: EH-feer. It is the Russian word for the ether (эфир), the medium once thought to join everything, and for being on air.

**A local app that links a project's inspirations, decisions, documents, work sessions and assets into one graph you can walk.** Open an entry and see what it came from and what it led to. Trace an asset back to the ruling that shaped it and the inspiration behind that.

It reads a project's own files and never writes them. Its own data (notes, links you add, layouts) lives in a store of its own, outside the project.

## Status

Steps 1 and 2 of the plan in `docs/design.md` are built. ephir reads a project through its Markdown, register, decision-log and klin ledger adapters and lays every entry out on a canvas: each page a frame, its entries cards inside. The canvas is drawn with WebGL, so ten thousand entries pan and zoom at the display's refresh rate. Select a card to see its links and open it in the inspector; Ctrl/Cmd+K finds any entry and flies to it. The same entries are a sortable table and a wall of pictures, with one shared filter and selection, and each entry has a full page with its text, pictures, turning 3D models and every link with the line it was read from.

Pictures and 3D models show on the canvas too, drawn by WebGL from thumbnails that ephir makes once and keeps in its store, and the model under the pointer turns. Cards and frames can be dragged where you want them, and stay there across reloads and rebuilds. Every card has its kind's colour, in full when it is lit and paled when it isn't: select a card to light its neighbours, or filter to light what matches. Three buttons under the board, Project, Pages and Entries, fly between the whole project, its pages and its entries close enough to read. Far out, pages too small for a title are named beside the board, a folder of them once, and every lit card stays big enough to show its colour; close in, a card is a tile with its title large across it, and links run behind the tiles. Press T on a card to trace it: the chain back to what it came from and forward to what it led to lights up on the canvas and narrows the table and the pictures. Press N to write a note of your own on an entry, in Markdown, and use "Link by hand…" to join two entries the project doesn't link yet, with a relation and a reason; both are kept in ephir's store, and the trace and the canvas follow hand links like any other.

The timeline (press 4) puts every dated entry in a lane by kind: rulings, briefs and inspirations as lines from when they were first seen to their last change of status, sessions as bars over the commits their logs list, and every commit as a tick. ephir reads the session logs and git's history (read-only) when the manifest names a `session-log` and a `git` source, and dates an entry that writes no date of its own by the first commit that has it. A project outside git works too: ephir notes in its store each new entry and change of status it sees from the day it first opens the project, and dates them by when their page was saved. Scroll or pinch to zoom the time, drag to pan, and hover for an entry's status changes and the commits that made them. Commits aren't on the canvas, so finding one with Ctrl/Cmd+K, or following one from the inspector, opens the timeline with it selected.

On the canvas, drag a card to move it, or a frame by its title; zoomed far out, drag anywhere in a frame. Drag the empty board, or hold Space or the middle button, to pan. Ctrl/Cmd+Z undoes a move, and the palette can put a card or its frame back where the layout puts it. The layout itself holds still: a new entry goes to the foot of its frame and a new file's frame below the board, and nothing already there moves, except that a frame that has grown pushes the frames below it and to its right out of its way. "Lay the board out again" in the palette tidies everything into source order, keeping what you placed by hand.

The page follows the project while it's open. Change a ruling's status or a title and the canvas, the table, the pictures and the timeline show it within a moment, without a reload. When entries are added or removed, a notice offers to refresh, and the refresh keeps your view, camera, selection, trace and filter.

## Running it

Node 24 or later.

```
npm install
npm run build
npm start                      # the demo project in demo/
npm start -- path/to/project   # any project with an ephir.json
```

Then open http://127.0.0.1:4870/. Press `?` for the keyboard. ephir follows the system's light or dark theme; press D, or the button at the top, to pick the other. `npm run dev` serves the page through Vite instead, for working on it. In the browser's console, `ephir.canvas`, `ephir.timeline` and `ephir.store` are the canvas, the timeline (once it has been opened) and the shared selection and filter: `ephir.canvas.state()` gives the camera, `ephir.canvas.goTo("pages")` flies, and `ephir.store.selected` is the selected card. `npm test` runs the tests.

The demo isn't a repository of its own, so its timeline shows only the commits ephir made to `demo/`. `node scripts/demo-history.ts` builds it into `.cache/demo-history` with a made-up history (the studio's November, rulings proposed and accepted, sessions that list their commits); serve that with `npm start -- .cache/demo-history`. The same demo always gives the same commit hashes, which is how the demo's session logs can name them.

To see it at scale, `node scripts/demo-large.ts` writes a made-up project of about 10,000 entries and 30,000 links to `.cache/demo-large`; serve that with `npm run dev -- .cache/demo-large` and open `/bench.html?r=webgl` (or `?r=pixi`) for the renderer bench. `node scripts/bench-layout.ts` times the layout engines.

ephir keeps what it makes (your notes and hand links, where you placed cards and frames, what it has seen change, and thumbnails of the project's media) in a store outside the project: `%LOCALAPPDATA%\ephir` on Windows, `~/Library/Application Support/ephir` on macOS and `~/.local/share/ephir` elsewhere, one folder per project. `--store <dir>` or the `EPHIR_STORE` variable puts it somewhere else, and the server prints where it is on start. Deleting a project's `cache` folder there is safe: thumbnails are made again when needed.

A project describes its sources in an `ephir.json` at its root; `demo/ephir.json` is an example. The demo project, Fernhollow, is made up, so the tests and screenshots never need a real one.

## Tools

`scripts/namegen.py` generates names from a set of tags, scores them and checks each on PyPI, npm and GitHub. It shortlisted names for this repository, and the owner chose `ephir` from its variants of *efir*: free on PyPI, npm and GitHub on 2026-12-18.

```
python -I scripts/namegen.py --tags link,trace,graph,timeline --check 20
```

## Licence

MIT.
